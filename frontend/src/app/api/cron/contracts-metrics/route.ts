import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { serverError } from '@/lib/api/server-error';
import { queueService } from '@/lib/contracts/queue.service';
import { withCronMonitoring } from '@/lib/observability/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Métriques et alertes de fiabilité des contrats (appelé toutes les 15 minutes par .github/workflows/contracts-metrics.yml ; la tâche échoue si `healthy` est faux). Authentification : « Authorization: Bearer CRON_SECRET ». */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  try {
    const report = await queueService.metrics();
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/contracts-metrics');
  }
}

export const GET = withCronMonitoring('contracts-metrics', handleGet);
