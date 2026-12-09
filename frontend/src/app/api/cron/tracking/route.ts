import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { serverError } from '@/lib/api/server-error';
import { runTrackingMaintenance } from '@/lib/tracking/retention.service';
import { withCronMonitoring } from '@/lib/observability/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Maintenance du suivi GPS : alertes « hors ligne », trajets abandonnés, purge selon la conservation de chaque agence.
 * Appelée toutes les 5 minutes (.github/workflows/tracking-maintenance.yml) avec « Authorization: Bearer CRON_SECRET ».
 */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  try {
    const report = await runTrackingMaintenance();
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/tracking');
  }
}

export const GET = withCronMonitoring('tracking', handleGet);
