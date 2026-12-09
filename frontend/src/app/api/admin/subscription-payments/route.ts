import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { subscriptionService } from '@/lib/services/subscription.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Registre des paiements d'abonnement : derniers règlements validés (une agence ou toutes) */
async function handleGet(req: NextRequest) {
  const gate = await requirePlatformPermissionApi('agencies.read');
  if (gate.denied) return gate.denied;
  try {
    const agencyId = req.nextUrl.searchParams.get('agencyId');
    if (agencyId && !UUID.test(agencyId)) {
      return NextResponse.json({ success: false, error: 'Agence invalide.' }, { status: 400 });
    }
    const limit = Number(req.nextUrl.searchParams.get('limit')) || 50;
    const payments = await subscriptionService.listPayments({ agencyId: agencyId ?? undefined, limit });
    return NextResponse.json({ success: true, data: payments }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/admin/subscription-payments');
  }
}

export const GET = withObservability('/api/admin/subscription-payments', handleGet);
