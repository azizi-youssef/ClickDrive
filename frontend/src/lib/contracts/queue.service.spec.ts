import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  claimed: [] as unknown[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  finishStatus: 'QUEUED',
  metrics: {} as Record<string, unknown>,
  enqueueResult: { ok: true, jobId: 'job-1', status: 'QUEUED', duplicate: false } as Record<string, unknown>,
  generate: vi.fn(),
}));

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      mocks.rpcCalls.push({ name, args });
      if (name === 'contract_job_claim') return { data: mocks.claimed, error: null };
      if (name === 'contract_job_finish') return { data: { ok: true, status: args.p_outcome === 'SUCCEEDED' ? 'SUCCEEDED' : args.p_outcome === 'FAILED' ? 'FAILED' : mocks.finishStatus }, error: null };
      if (name === 'contract_job_enqueue') return { data: mocks.enqueueResult, error: null };
      if (name === 'contract_reliability_metrics') return { data: mocks.metrics, error: null };
      return { data: null, error: { message: 'inconnu' } };
    },
  }),
}));
vi.mock('./generation.service', () => ({ generationService: { generate: mocks.generate } }));

import { ContractServiceError } from './service-shared';
import { classifyFailure, evaluateAlerts, queueService, type ReliabilityMetrics } from './queue.service';

const job = (n: number, overrides: Record<string, unknown> = {}) => ({
  jobId: `job-${n}`, contractId: `contract-${n}`, agencyId: 'agency', actorId: 'actor', regenerate: false, attempt: 1, maxAttempts: 4, ...overrides,
});
const finishes = () => mocks.rpcCalls.filter((call) => call.name === 'contract_job_finish').map((call) => call.args);
const base: ReliabilityMetrics = { queued: 0, running: 0, retrying: 0, dead: 0, failed24h: 0, succeeded24h: 0, oldestQueuedSeconds: 0, stuckGenerating: 0, p95DurationMs: 0 };

beforeEach(() => {
  mocks.claimed = [];
  mocks.rpcCalls = [];
  mocks.finishStatus = 'QUEUED';
  mocks.generate.mockReset();
  mocks.generate.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('classifyFailure', () => {
  it('infrastructure (5xx) ou inattendu : nouvelle tentative ; règle métier (4xx) : échec définitif', () => {
    expect(classifyFailure(new ContractServiceError(503, 'RENDERER_UNAVAILABLE', 'x'))).toEqual({ outcome: 'RETRY', code: 'RENDERER_UNAVAILABLE' });
    expect(classifyFailure(new ContractServiceError(422, 'FILL_ISSUES', 'x'))).toEqual({ outcome: 'FAILED', code: 'FILL_ISSUES' });
    expect(classifyFailure(new ContractServiceError(409, 'RENDERER_NOT_CONFIGURED', 'x')).outcome).toBe('FAILED');
    expect(classifyFailure(new Error('boom'))).toEqual({ outcome: 'RETRY', code: 'UNEXPECTED' });
  });
});

describe('queueService.enqueue', () => {
  it('transmet la clé d’idempotence et la demande de régénération', async () => {
    const result = await queueService.enqueue('agency', 'actor', 'contract', { regenerate: true, idempotencyKey: 'cle-idempotence' });
    expect(result).toEqual({ jobId: 'job-1', status: 'QUEUED', duplicate: false, alreadyGenerated: false });
    expect(mocks.rpcCalls[0].args).toMatchObject({ p_regenerate: true, p_idempotency_key: 'cle-idempotence', p_agency_id: 'agency' });
  });

  it('contrat déjà généré : aucune demande ; refus de la base : erreur métier', async () => {
    mocks.enqueueResult = { ok: true, jobId: null, status: 'GENERATED', alreadyGenerated: true };
    expect(await queueService.enqueue('a', 'b', 'c')).toMatchObject({ jobId: null, alreadyGenerated: true });
    mocks.enqueueResult = { ok: false, code: 'not_found' };
    await expect(queueService.enqueue('a', 'b', 'c')).rejects.toBeInstanceOf(ContractServiceError);
    mocks.enqueueResult = { ok: true, jobId: 'job-1', status: 'QUEUED', duplicate: false };
  });
});

describe('queueService.runWorker', () => {
  it('file vide : rien à faire', async () => {
    expect(await queueService.runWorker()).toMatchObject({ claimed: 0, succeeded: 0 });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('succès, échec définitif, panne transitoire et abandon sont clôturés avec le bon résultat', async () => {
    mocks.claimed = [job(1), job(2), job(3), job(4, { regenerate: true })];
    mocks.generate
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new ContractServiceError(422, 'FILL_ISSUES', 'x'))
      .mockRejectedValueOnce(new ContractServiceError(503, 'RENDERER_UNAVAILABLE', 'x'))
      .mockRejectedValueOnce(new Error('boom'));
    const report = await queueService.runWorker();
    // 1 succès, 1 échec, 2 pannes (la dernière renvoyée DEAD par la base serait comptée abandonnée)
    expect(report).toMatchObject({ claimed: 4, succeeded: 1, failed: 1, retried: 2 });
    expect(finishes().map((f) => [f.p_outcome, f.p_error_code])).toEqual([
      ['SUCCEEDED', null], ['FAILED', 'FILL_ISSUES'], ['RETRY', 'RENDERER_UNAVAILABLE'], ['RETRY', 'UNEXPECTED'],
    ]);
    expect(mocks.generate).toHaveBeenLastCalledWith('agency', 'actor', 'contract-4', { regenerate: true });
  });

  it('dernière tentative épuisée : comptée comme abandonnée', async () => {
    mocks.claimed = [job(1, { attempt: 4 })];
    mocks.generate.mockRejectedValue(new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'x'));
    mocks.finishStatus = 'DEAD';
    expect(await queueService.runWorker()).toMatchObject({ abandoned: 1, retried: 0 });
  });

  it('demandeur supprimé : échec définitif sans génération', async () => {
    mocks.claimed = [job(1, { actorId: null })];
    expect(await queueService.runWorker()).toMatchObject({ failed: 1 });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(finishes()[0]).toMatchObject({ p_outcome: 'FAILED', p_error_code: 'ACTOR_MISSING' });
  });

  it('budget de temps dépassé : la demande est rendue sans être générée', async () => {
    mocks.claimed = [job(1), job(2)];
    let t = 0;
    const report = await queueService.runWorker(() => (t += 40_000));
    expect(report.skipped).toBeGreaterThanOrEqual(1);
    expect(finishes().some((f) => f.p_error_code === 'TIME_BUDGET')).toBe(true);
  });
});

describe('alertes de fiabilité', () => {
  it('métriques saines : aucune alerte', () => {
    expect(evaluateAlerts({ ...base, queued: 3, succeeded24h: 40, failed24h: 1, p95DurationMs: 8000 })).toEqual({ healthy: true, alerts: [], metrics: expect.any(Object) });
  });

  it('chaque dérive déclenche son alerte', () => {
    const report = evaluateAlerts({ ...base, oldestQueuedSeconds: 3600, dead: 1, stuckGenerating: 2, failed24h: 8, succeeded24h: 2, p95DurationMs: 90_000 });
    expect(report.healthy).toBe(false);
    expect(report.alerts).toEqual(['QUEUE_STALLED', 'DEAD_JOBS', 'STUCK_GENERATING', 'HIGH_FAILURE_RATE', 'SLOW_GENERATION']);
  });

  it('taux d’échec ignoré sur un trop petit échantillon', () => {
    expect(evaluateAlerts({ ...base, failed24h: 2, succeeded24h: 0 }).alerts).toEqual([]);
  });

  it('metrics() complète les valeurs absentes par zéro', async () => {
    mocks.metrics = { dead: 2 };
    const report = await queueService.metrics();
    expect(report.alerts).toEqual(['DEAD_JOBS']);
    expect(report.metrics.queued).toBe(0);
  });
});
