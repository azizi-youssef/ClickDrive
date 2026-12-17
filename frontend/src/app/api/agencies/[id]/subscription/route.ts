import { apiFail } from '@/lib/api/response';
import { isUuid } from '@/lib/api/uuid';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { subscriptionService } from '@/lib/services/subscription.service';

type RouteContext = { params: Promise<{ id: string }> };

/** Formule en cours, demande de changement en attente de paiement (le cas échéant) et derniers règlements */
async function handleGet(_request: NextRequest, context: RouteContext) {
  const { id: agencyId } = await context.params;
  const gate = await requireAgencyPermissionApi(agencyId, 'reports.read');
  if (gate.denied) return gate.denied;

  try {
    const [subscription, pendingChange, payments] = await Promise.all([
      subscriptionService.getAgencySubscription(agencyId),
      subscriptionService.getPendingPlanChange(agencyId),
      // Historique des règlements de l'agence : une panne du registre ne bloque pas l'écran d'abonnement
      subscriptionService.listPayments({ agencyId, limit: 12 }).catch(() => []),
    ]);
    return NextResponse.json({ success: true, data: subscription, pendingChange, payments });
  } catch (error: unknown) {
    return serverError(error, '/api/agencies/[id]/subscription', "Erreur lors du chargement de l'abonnement.");
  }
}

/**
 * Demande de changement de formule. La formule actuelle reste active : la nouvelle ne s'applique
 * qu'une fois le paiement reçu et la demande validée par l'administration ClickDrive.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id: agencyId } = await context.params;
  const gate = await requireAgencyPermissionApi(agencyId, 'agencies.update');
  if (gate.denied) return gate.denied;

  const body: unknown = await request.json().catch(() => null);
  const planSlug =
    typeof body === 'object' && body !== null && 'planSlug' in body && typeof body.planSlug === 'string'
      ? body.planSlug
      : null;
  if (!planSlug) {
    return apiFail('Le paramètre planSlug est obligatoire.', 422);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(planSlug)) {
    return apiFail('Formule inconnue.', 422);
  }

  try {
    const result = await subscriptionService.requestPlanChange(agencyId, planSlug, gate.auth.userId);
    if (!result.success) {
      return apiFail(result.error, result.conflict ? 409 : 400);
    }
    return NextResponse.json({ success: true, pendingChange: result.request }, { status: 202 });
  } catch (error: unknown) {
    return serverError(error, '/api/agencies/[id]/subscription', 'Erreur lors de la demande de changement de formule.');
  }
}

/** L'agence retire sa demande en attente */
async function handleDelete(request: NextRequest, context: RouteContext) {
  const { id: agencyId } = await context.params;
  const gate = await requireAgencyPermissionApi(agencyId, 'agencies.update');
  if (gate.denied) return gate.denied;

  const requestId = request.nextUrl.searchParams.get('requestId');
  if (!requestId) {
    return apiFail('Le paramètre requestId est obligatoire.', 422);
  }
  if (!isUuid(requestId)) {
    return apiFail('Demande introuvable.', 404);
  }
  try {
    const result = await subscriptionService.cancelPlanChange(agencyId, requestId);
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (error: unknown) {
    return serverError(error, '/api/agencies/[id]/subscription', "Erreur lors de l'annulation de la demande.");
  }
}

export const GET = withObservability('/api/agencies/[id]/subscription', handleGet);
export const POST = withObservability('/api/agencies/[id]/subscription', handlePost);
export const DELETE = withObservability('/api/agencies/[id]/subscription', handleDelete);
