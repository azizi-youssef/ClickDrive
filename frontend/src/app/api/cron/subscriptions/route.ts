import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { runSubscriptionLifecycle } from '@/lib/subscriptions/lifecycle-runner';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authorized(req: NextRequest): boolean | null {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return null;
  const header = req.headers.get('authorization') ?? '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/**
 * Échéances des abonnements d'agences et relances (J-7, J-1, retard, expiration).
 * Appelée chaque jour par .github/workflows/subscription-lifecycle.yml avec « Authorization: Bearer CRON_SECRET ».
 * Simulation seule tant que SUBSCRIPTION_LIFECYCLE_ENABLED n'est pas « true ».
 */
export async function GET(req: NextRequest) {
  const allowed = authorized(req);
  if (allowed === null) {
    return NextResponse.json({ success: false, error: 'CRON_SECRET non configuré.' }, { status: 503 });
  }
  if (!allowed) {
    return NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 401 });
  }
  try {
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL?.trim() || req.nextUrl.origin).replace(/\/$/, '');
    const enabled = process.env.SUBSCRIPTION_LIFECYCLE_ENABLED?.trim().toLowerCase() === 'true';
    const report = await runSubscriptionLifecycle({ enabled, appUrl });
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/subscriptions');
  }
}
