import { logger } from '@/lib/observability/logger';
import { createAdminClient } from '@/lib/supabase/server';

/**
 * Supervision des tâches planifiées : chaque exécution écrit son résultat en base (`record_job_heartbeat`),
 * et le contrôle de santé détaillé compare la dernière réussite à la cadence attendue de la tâche.
 * Écriture « au mieux » : une panne de supervision ne doit jamais faire échouer la tâche elle-même.
 */

/** Cadence attendue (secondes) de chaque tâche : voir .github/workflows/*.yml */
export const JOB_EXPECTATIONS: Record<string, number> = {
  'booking-follow-up': 15 * 60,
  'contracts-worker': 5 * 60,
  'contracts-metrics': 30 * 60,
  'contracts-reconcile': 24 * 3600,
  subscriptions: 24 * 3600,
  tracking: 5 * 60,
};

/** Une tâche est « en retard » au-delà de ce multiple de sa cadence (GitHub Actions n'est pas ponctuel) */
export const STALE_FACTOR = 3;

export async function recordJobHeartbeat(
  job: string,
  status: 'ok' | 'failed',
  durationMs: number,
  error?: string
): Promise<void> {
  try {
    const admin = await createAdminClient();
    if (!admin) return;
    const { error: rpcError } = await admin.rpc('record_job_heartbeat', {
      p_job: job,
      p_status: status,
      p_duration_ms: Math.max(0, Math.round(durationMs)),
      p_error: error ?? null,
    });
    if (rpcError) logger.warn('job_heartbeat.write_failed', { job, code: rpcError.code });
  } catch {
    logger.warn('job_heartbeat.write_failed', { job });
  }
}

export interface JobHeartbeatRow {
  job: string;
  last_started_at: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_status: 'ok' | 'failed';
  last_duration_ms: number | null;
  consecutive_failures: number;
  last_error: string | null;
  run_count: number;
}

export type JobHealth = 'ok' | 'stale' | 'failing' | 'never_ran';

export interface JobReport {
  job: string;
  health: JobHealth;
  expectedEverySeconds: number;
  lastSuccessAgeSeconds: number | null;
  consecutiveFailures: number;
  lastDurationMs: number | null;
  lastError: string | null;
}

/** Fonction pure : état de chaque tâche attendue (une tâche jamais vue est « never_ran ») */
export function evaluateJobs(rows: JobHeartbeatRow[], now: number = Date.now()): JobReport[] {
  const byJob = new Map(rows.map((row) => [row.job, row]));
  return Object.entries(JOB_EXPECTATIONS).map(([job, every]) => {
    const row = byJob.get(job);
    if (!row) {
      return { job, health: 'never_ran', expectedEverySeconds: every, lastSuccessAgeSeconds: null, consecutiveFailures: 0, lastDurationMs: null, lastError: null };
    }
    const age = row.last_success_at ? Math.round((now - new Date(row.last_success_at).getTime()) / 1000) : null;
    let health: JobHealth = 'ok';
    if (row.consecutive_failures >= 3) health = 'failing';
    else if (age === null || age > every * STALE_FACTOR) health = 'stale';
    return {
      job,
      health,
      expectedEverySeconds: every,
      lastSuccessAgeSeconds: age,
      consecutiveFailures: row.consecutive_failures,
      lastDurationMs: row.last_duration_ms,
      lastError: row.last_error,
    };
  });
}

/** Lit les battements (service_role). `null` si la supervision est indisponible (migration absente, panne). */
export async function readJobHeartbeats(): Promise<JobHeartbeatRow[] | null> {
  try {
    const admin = await createAdminClient();
    if (!admin) return null;
    const { data, error } = await admin.rpc('list_job_heartbeats');
    if (error) return null;
    return (data ?? []) as JobHeartbeatRow[];
  } catch {
    return null;
  }
}
