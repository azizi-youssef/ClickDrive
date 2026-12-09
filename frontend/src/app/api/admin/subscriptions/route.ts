import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { subscriptionService } from '@/lib/services/subscription.service';

/**
 * Abonnements de la plateforme. `?only=stats` : seulement les statistiques (MRR, abonnés, répartition),
 * agrégées en base, sans construire la liste des agences (vue d'ensemble admin).
 */
async function handleGet(request: NextRequest) {
  const gate = await requirePlatformPermissionApi('agencies.read');
  if (gate.denied) return gate.denied;

  if (request.nextUrl.searchParams.get('only') === 'stats') {
    try {
      const stats = await subscriptionService.getSubscriptionStats();
      return NextResponse.json({ success: true, data: { stats } });
    } catch (error: unknown) {
      return serverError(error, '/api/admin/subscriptions', 'Impossible de charger les statistiques d’abonnement.');
    }
  }

  try {
    const [subscriptions, stats, plans] = await Promise.all([
      subscriptionService.getAllAgencySubscriptions(),
      subscriptionService.getSubscriptionStats(),
      subscriptionService.getSubscriptionPlans(),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        subscriptions,
        stats,
        plans,
      },
    });
  } catch (error: unknown) {
    return serverError(error, '/api/admin/subscriptions', 'Impossible de charger les abonnements.');
  }
}

const agencyId = z.string().uuid('Agence invalide');
const reason = z.string().trim().max(500, 'Motif trop long');
const reference = z.string().trim().max(120, 'Référence de paiement trop longue');

/** Une action = un schéma : chaque champ n'est accepté que pour l'action qui l'utilise */
const actionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('change_plan'),
    agencyId,
    planSlug: z.string().trim().min(1, 'Formule obligatoire').max(60),
    reason,
    amount: z.number().min(0, 'Montant invalide').max(1_000_000).optional(),
    paymentReference: reference.optional(),
  }),
  z.object({
    action: z.literal('record_payment'),
    agencyId,
    paymentReference: reference.min(1, 'Indiquez la référence du paiement reçu'),
    months: z.number().int().min(1, 'Durée invalide').max(12, 'Durée invalide').default(1),
    amount: z.number().positive('Montant invalide').max(1_000_000).optional(),
    reason: reason.optional(),
  }),
  z.object({
    action: z.literal('start_trial'),
    agencyId,
    planSlug: z.string().trim().min(1).max(60).optional(),
    days: z.number().int().min(1, 'Durée invalide').max(90, 'Durée invalide'),
    reason,
  }),
  z.object({
    action: z.literal('set_custom_limit'),
    agencyId,
    limit: z.number().int().min(1, 'Limite invalide').max(10_000).nullable(),
    reason,
  }),
  z.object({ action: z.literal('cancel'), agencyId, reason }),
  z.object({ action: z.literal('set_auto_renew'), agencyId, autoRenew: z.boolean(), reason: reason.optional() }),
]);

/**
 * Actions de l'administration sur l'abonnement d'une agence : changement direct (motif obligatoire, flotte
 * contrôlée), paiement / renouvellement, essai, limite sur mesure, résiliation, renouvellement automatique.
 * Tout passe par une transaction SQL qui alimente le registre des paiements et le journal d'audit.
 */
async function handlePatch(request: NextRequest) {
  const gate = await requirePlatformPermissionApi('agencies.update');
  if (gate.denied) return gate.denied;

  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object') {
    return NextResponse.json({ success: false, error: 'JSON invalide.' }, { status: 400 });
  }

  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message ?? 'Requête invalide.' }, { status: 422 });
  }

  try {
    const input = parsed.data;
    const result = await subscriptionService.manageAgencySubscription(
      {
        agencyId: input.agencyId,
        action: input.action,
        reason: 'reason' in input ? input.reason : undefined,
        planSlug: 'planSlug' in input ? input.planSlug : undefined,
        months: 'months' in input ? input.months : undefined,
        amount: 'amount' in input ? input.amount : undefined,
        paymentReference: 'paymentReference' in input ? input.paymentReference : undefined,
        days: 'days' in input ? input.days : undefined,
        limit: 'limit' in input ? input.limit : undefined,
        autoRenew: 'autoRenew' in input ? input.autoRenew : undefined,
      },
      gate.auth.userId
    );
    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: result.code === 'not_found' ? 404 : 400 });
    }
    return NextResponse.json({ success: true, data: result.subscription });
  } catch (error: unknown) {
    return serverError(error, '/api/admin/subscriptions', 'Erreur lors de la mise à jour.');
  }
}

export const GET = withObservability('/api/admin/subscriptions', handleGet);
export const PATCH = withObservability('/api/admin/subscriptions', handlePatch);
