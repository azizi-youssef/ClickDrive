import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { serverError } from '@/lib/api/server-error';
import { runSubscriptionLifecycle } from '@/lib/subscriptions/lifecycle-runner';
import { withCronMonitoring } from '@/lib/observability/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Échéances des abonnements d'agences et relances (J-7, J-1, retard, expiration).
 * Appelée chaque jour par .github/workflows/subscription-lifecycle.yml avec « Authorization: Bearer CRON_SECRET ».
 * Simulation seule tant que SUBSCRIPTION_LIFECYCLE_ENABLED n'est pas « true ».
 */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  try {
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL?.trim() || req.nextUrl.origin).replace(/\/$/, '');
    const enabled = process.env.SUBSCRIPTION_LIFECYCLE_ENABLED?.trim().toLowerCase() === 'true';
    const report = await runSubscriptionLifecycle({ enabled, appUrl });
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/subscriptions');
  }
}

export const GET = withCronMonitoring('subscriptions', handleGet);
