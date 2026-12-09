import { logger } from '@/lib/observability/logger';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { generationService } from './generation.service';
import { ContractServiceError, dbFailure, failFromCode } from './service-shared';

/**
 * File de génération asynchrone des contrats.
 *
 * Le serveur de l'agence ne génère plus dans la requête HTTP : il met une demande en file (`enqueue`, idempotente : une seule
 * demande active par contrat, une clé rejouée renvoie la même demande) puis un travailleur périodique (`runWorker`, route cron)
 * la réserve avec un bail et appelle `generationService.generate` (qui garde son propre jeton de verrouillage).
 *   - erreur transitoire (convertisseur ou stockage indisponible, base, inattendue) → nouvelle tentative avec délai croissant, puis « abandonnée » ;
 *   - erreur définitive (modèle invalide, champs manquants, état du contrat) → « échouée », sans nouvelle tentative.
 * Chaque étape écrit un événement dans l'historique du contrat (contract_events) ; jamais de donnée d'identité.
 */

export type EnqueueResult = {
  /** Null : le contrat est déjà généré et aucune régénération n'a été demandée */
  jobId: string | null;
  status: string;
  duplicate: boolean;
  alreadyGenerated: boolean;
};

export type WorkerReport = { claimed: number; succeeded: number; retried: number; failed: number; abandoned: number; skipped: number };

type ClaimedJob = { jobId: string; contractId: string; agencyId: string; actorId: string | null; regenerate: boolean; attempt: number; maxAttempts: number };

export type ReliabilityMetrics = {
  queued: number;
  running: number;
  retrying: number;
  dead: number;
  failed24h: number;
  succeeded24h: number;
  oldestQueuedSeconds: number;
  stuckGenerating: number;
  p95DurationMs: number;
};

/** Seuils d'alerte (secondes / nombres). Dépasser l'un d'eux rend `healthy` faux. */
export const ALERT_THRESHOLDS = {
  oldestQueuedSeconds: 15 * 60,
  dead: 0,
  stuckGenerating: 0,
  failureRate24h: 0.5,
  failureRateMinSample: 5,
  p95DurationMs: 45_000,
} as const;

export type MetricsReport = { healthy: boolean; alerts: string[]; metrics: ReliabilityMetrics };

const METRIC_KEYS = ['queued', 'running', 'retrying', 'dead', 'failed24h', 'succeeded24h', 'oldestQueuedSeconds', 'stuckGenerating', 'p95DurationMs'] as const satisfies readonly (keyof ReliabilityMetrics)[];

const WORKER_BATCH = 2;
const LEASE_SECONDS = 180;
const TIME_BUDGET_MS = 50_000;

/** Un échec est transitoire (donc réessayé) s'il vient de l'infrastructure ; les refus de règle (4xx) sont définitifs */
export function classifyFailure(error: unknown): { outcome: 'RETRY' | 'FAILED'; code: string } {
  if (error instanceof ContractServiceError) {
    const code = /^[A-Za-z0-9_]{1,60}$/.test(error.code) ? error.code : 'ERROR';
    return { outcome: error.status >= 500 ? 'RETRY' : 'FAILED', code };
  }
  return { outcome: 'RETRY', code: 'UNEXPECTED' };
}

export const queueService = {
  async enqueue(agencyId: string, actorId: string, contractId: string, options: { regenerate?: boolean; idempotencyKey?: string | null } = {}): Promise<EnqueueResult> {
    const supabase = await requireServiceRoleClient('contracts.queue.enqueue');
    const { data, error } = await supabase.rpc('contract_job_enqueue', {
      p_contract_id: contractId,
      p_agency_id: agencyId,
      p_actor_id: actorId,
      p_regenerate: options.regenerate === true,
      p_idempotency_key: options.idempotencyKey ?? null,
    });
    if (error) throw dbFailure('mise en file de la génération', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string; jobId?: string | null; status?: string; duplicate?: boolean; alreadyGenerated?: boolean };
    if (!result.ok) failFromCode(result.code);
    return { jobId: result.jobId ?? null, status: String(result.status ?? 'QUEUED'), duplicate: result.duplicate === true, alreadyGenerated: result.alreadyGenerated === true };
  },

  /** Demandes récentes d'un contrat (lecture par le serveur, après contrôle du droit de l'agence) */
  async listForContract(agencyId: string, contractId: string, limit = 10) {
    const supabase = await requireServiceRoleClient('contracts.queue.list');
    const { data, error } = await supabase
      .from('contract_generation_jobs')
      .select('id, status, attempts, max_attempts, last_error_code, created_at, started_at, finished_at, duration_ms, regenerate')
      .eq('agency_id', agencyId)
      .eq('contract_id', contractId)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 50));
    if (error) throw dbFailure('lecture des demandes de génération', error);
    return data ?? [];
  },

  async runWorker(now: () => number = Date.now): Promise<WorkerReport> {
    const supabase = await requireServiceRoleClient('contracts.queue.worker');
    const report: WorkerReport = { claimed: 0, succeeded: 0, retried: 0, failed: 0, abandoned: 0, skipped: 0 };
    const startedAt = now();

    const { data, error } = await supabase.rpc('contract_job_claim', { p_limit: WORKER_BATCH, p_lease_seconds: LEASE_SECONDS });
    if (error) throw dbFailure('réservation des demandes de génération', error);
    const jobs = (Array.isArray(data) ? data : []) as ClaimedJob[];
    report.claimed = jobs.length;

    const finish = async (jobId: string, outcome: 'SUCCEEDED' | 'RETRY' | 'FAILED', code: string | null) => {
      const { data: finished, error: finishError } = await supabase.rpc('contract_job_finish', {
        p_job_id: jobId,
        p_outcome: outcome,
        p_error_code: code,
        p_retry_in_seconds: 60,
      });
      if (finishError) {
        // Le bail finira par expirer et la demande repartira en file : on le signale sans interrompre le lot
        logger.error('contracts.cloture_de_la_demande_impossible', { detail: finishError.code });
        return null;
      }
      return (finished ?? {}) as { ok?: boolean; status?: string };
    };

    for (const job of jobs) {
      // Plus assez de temps pour une génération : la demande est rendue, sans consommer de tentative utile
      if (now() - startedAt > TIME_BUDGET_MS) {
        await finish(job.jobId, 'RETRY', 'TIME_BUDGET');
        report.skipped += 1;
        continue;
      }
      if (!job.actorId) {
        await finish(job.jobId, 'FAILED', 'ACTOR_MISSING');
        report.failed += 1;
        continue;
      }
      try {
        await generationService.generate(job.agencyId, job.actorId, job.contractId, { regenerate: job.regenerate });
        await finish(job.jobId, 'SUCCEEDED', null);
        report.succeeded += 1;
      } catch (error) {
        const { outcome, code } = classifyFailure(error);
        const result = await finish(job.jobId, outcome, code);
        if (outcome === 'FAILED') report.failed += 1;
        else if (result?.status === 'DEAD') report.abandoned += 1;
        else report.retried += 1;
      }
    }
    return report;
  },

  async metrics(): Promise<MetricsReport> {
    const supabase = await requireServiceRoleClient('contracts.queue.metrics');
    const { data, error } = await supabase.rpc('contract_reliability_metrics');
    if (error) throw dbFailure('lecture des métriques', error);
    const raw = (data ?? {}) as Partial<Record<keyof ReliabilityMetrics, unknown>>;
    const metrics = Object.fromEntries(METRIC_KEYS.map((key) => [key, Number(raw[key] ?? 0)])) as ReliabilityMetrics;
    return evaluateAlerts(metrics);
  },
};

export function evaluateAlerts(metrics: ReliabilityMetrics): MetricsReport {
  const alerts: string[] = [];
  if (metrics.oldestQueuedSeconds > ALERT_THRESHOLDS.oldestQueuedSeconds) alerts.push('QUEUE_STALLED');
  if (metrics.dead > ALERT_THRESHOLDS.dead) alerts.push('DEAD_JOBS');
  if (metrics.stuckGenerating > ALERT_THRESHOLDS.stuckGenerating) alerts.push('STUCK_GENERATING');
  const total = metrics.failed24h + metrics.succeeded24h;
  if (total >= ALERT_THRESHOLDS.failureRateMinSample && metrics.failed24h / total > ALERT_THRESHOLDS.failureRate24h) alerts.push('HIGH_FAILURE_RATE');
  if (metrics.p95DurationMs > ALERT_THRESHOLDS.p95DurationMs) alerts.push('SLOW_GENERATION');
  return { healthy: alerts.length === 0, alerts, metrics };
}
