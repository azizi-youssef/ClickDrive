import { describe, expect, it } from 'vitest';
import { evaluateJobs, JOB_EXPECTATIONS, type JobHeartbeatRow } from './heartbeat';

const now = Date.parse('2026-12-17T12:00:00Z');
const row = (job: string, over: Partial<JobHeartbeatRow> = {}): JobHeartbeatRow => ({
  job, last_started_at: null, last_success_at: '2026-12-17T11:58:00Z', last_failure_at: null, last_status: 'ok',
  last_duration_ms: 120, consecutive_failures: 0, last_error: null, run_count: 10, ...over,
});

describe('evaluateJobs', () => {
  it('signale never_ran pour une tâche jamais vue et ok pour une tâche récente', () => {
    const reports = evaluateJobs([row('tracking')], now);
    expect(reports.find((r) => r.job === 'tracking')?.health).toBe('ok');
    expect(reports.find((r) => r.job === 'contracts-worker')?.health).toBe('never_ran');
    expect(reports).toHaveLength(Object.keys(JOB_EXPECTATIONS).length);
  });
  it('signale stale au-delà de 3× la cadence et failing après 3 échecs consécutifs', () => {
    const reports = evaluateJobs([
      row('tracking', { last_success_at: '2026-12-17T11:30:00Z' }),
      row('contracts-worker', { consecutive_failures: 3, last_status: 'failed' }),
    ], now);
    expect(reports.find((r) => r.job === 'tracking')?.health).toBe('stale');
    expect(reports.find((r) => r.job === 'contracts-worker')?.health).toBe('failing');
  });
});
