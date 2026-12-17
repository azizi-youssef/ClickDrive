import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { withObservability } from '@/lib/observability/api';
import { evaluateJobs, readJobHeartbeats } from '@/lib/observability/heartbeat';
import { getSupabaseCircuit } from '@/lib/supabase/resilient-fetch';
import { createAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CHECK_TIMEOUT_MS = 4000;

async function timed<T>(fn: () => PromiseLike<T>): Promise<{ ok: boolean; ms: number; value?: T }> {
  const started = performance.now();
  try {
    const value = await Promise.race([
      Promise.resolve(fn()),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS)),
    ]);
    return { ok: true, ms: Math.round(performance.now() - started), value };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - started) };
  }
}

/**
 * Santé détaillée (protégée par CRON_SECRET, appelée par .github/workflows/health-watch.yml) :
 * base, Auth, Storage, état du disjoncteur et fraîcheur de chaque tâche planifiée.
 * `healthy:false` => la tâche GitHub échoue et alerte. La route publique /api/health reste minimale.
 */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;

  const admin = await createAdminClient().catch(() => null);
  if (!admin) {
    return NextResponse.json({ healthy: false, error: 'service-role indisponible' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  const [database, auth, storage, heartbeats] = await Promise.all([
    timed(async () => {
      const { error } = await admin.from('platform_settings').select('id').limit(1);
      if (error) throw error;
    }),
    timed(async () => {
      const { error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
      if (error) throw error;
    }),
    timed(async () => {
      const { error } = await admin.storage.listBuckets();
      if (error) throw error;
    }),
    readJobHeartbeats(),
  ]);

  const jobs = heartbeats ? evaluateJobs(heartbeats) : null;
  const problems: string[] = [];
  if (!database.ok) problems.push('database');
  if (!auth.ok) problems.push('auth');
  if (!storage.ok) problems.push('storage');
  if (jobs) {
    for (const job of jobs) {
      if (job.health === 'stale' || job.health === 'failing') problems.push(`job:${job.job}:${job.health}`);
    }
  }
  const circuit = getSupabaseCircuit();
  if (circuit.state !== 'closed') problems.push(`circuit:${circuit.state}`);

  const healthy = problems.length === 0;
  return NextResponse.json(
    {
      healthy,
      problems,
      checks: { database, auth, storage },
      circuit: { state: circuit.state, consecutiveFailures: circuit.consecutiveFailures },
      jobs: jobs ?? 'supervision indisponible (migration 20261217000100 non appliquée ?)',
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}

export const GET = withObservability('/api/health/detailed', handleGet);
