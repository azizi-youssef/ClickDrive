import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { subscriptionService } from '@/lib/services/subscription.service';

const capacitySchema = z.object({
  planSlug: z.string().trim().min(1, 'Formule obligatoire').max(60),
  maxVehicles: z.number().int('La capacité doit être un nombre entier').min(1, 'Capacité invalide').max(10_000, 'Capacité invalide'),
  reason: z.string().trim().min(3, 'Indiquez le motif (3 caractères minimum)').max(500, 'Motif trop long'),
});

/**
 * Capacité (nombre de véhicules) d'une formule d'abonnement. Une transaction SQL contrôle l'ordre des formules,
 * refuse toute modification qui mettrait une agence abonnée en infraction, et alimente le journal d'audit.
 */
async function handlePatch(request: NextRequest) {
  const gate = await requirePlatformPermissionApi('agencies.update');
  if (gate.denied) return gate.denied;

  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object') {
    return NextResponse.json({ success: false, error: 'JSON invalide.' }, { status: 400 });
  }
  const parsed = capacitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message ?? 'Requête invalide.' }, { status: 422 });
  }

  try {
    const result = await subscriptionService.setPlanCapacity(parsed.data, gate.auth.userId);
    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error, code: result.code }, { status: result.code === 'plan_unavailable' ? 404 : 409 });
    }
    return NextResponse.json({ success: true, data: { changed: result.changed, plans: result.plans } });
  } catch (error: unknown) {
    return serverError(error, '/api/admin/subscription-plans', 'Erreur lors de la mise à jour de la capacité.');
  }
}

export const PATCH = withObservability('/api/admin/subscription-plans', handlePatch);
