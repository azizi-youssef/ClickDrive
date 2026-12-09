import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { serverError } from '@/lib/api/server-error';
import { runBookingFollowUp } from '@/lib/bookings/follow-up-runner';
import { withCronMonitoring } from '@/lib/observability/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Relances des demandes sans réponse et demandes d'avis. Appelée toutes les 15 minutes par une
 * tâche planifiée (.github/workflows/booking-follow-up.yml) avec « Authorization: Bearer CRON_SECRET ».
 */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || req.nextUrl.origin;
    const report = await runBookingFollowUp(appUrl.replace(/\/$/, ''));
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/booking-follow-up');
  }
}

export const GET = withCronMonitoring('booking-follow-up', handleGet);
