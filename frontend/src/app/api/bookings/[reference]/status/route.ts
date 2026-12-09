import { withObservability } from '@/lib/observability/api';
import { agencyBookingActionSchema } from '@clickdrive/shared/booking-schema';
import { serverError } from '@/lib/api/server-error';
import { after, NextRequest, NextResponse } from 'next/server';
import { notifyBookingStatusByReference } from '@/lib/bookings/notifications';
import { trackServerEvent } from '@/lib/analytics/server';
import { getServerAuth, hasAccessPermission } from '@/lib/auth/server';
import { bookingsService, type AgencyDecisionResult } from '@/lib/services/bookings.service';
import { prepareContractAfterApproval } from '@/lib/contracts/automation';

/** Code HTTP d'une décision agence (la réponse ne contient jamais de détail technique) */
function decisionStatus(result: AgencyDecisionResult): number {
  if (result.success) return 200;
  if (result.forbidden) return 403;
  if (result.notFound) return 404;
  if (result.availabilityConflict || result.transitionConflict) return 409;
  if (result.serviceUnavailable) return 503;
  return 400;
}

async function handlePost(
  req: NextRequest,
  context: { params: Promise<{ reference: string }> }
) {
  try {
    const { reference } = await context.params;
    const body = await req.json();
    const parsed = agencyBookingActionSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(', ') },
        { status: 400 }
      );
    }

    const auth = await getServerAuth();
    if (!auth) {
      return NextResponse.json({ success: false, error: 'Authentification requise' }, { status: 401 });
    }

    const booking = await bookingsService.getBookingByReference(reference);
    if (!booking) {
      return NextResponse.json({ success: false, error: 'Réservation introuvable' }, { status: 404 });
    }

    if (!(await hasAccessPermission('bookings.manage', booking.agency_id))) {
      return NextResponse.json({ success: false, error: 'Accès refusé' }, { status: 403 });
    }

    const { action, notes, reason, alternativeVehicleId } = parsed.data;
    // Le client est prévenu par e-mail de la réponse de l'agence (envoi après la réponse HTTP)
    const appUrl = req.nextUrl.origin;

    if (action === 'approve') {
      const result = await bookingsService.approveBooking(reference, notes, auth.userId);
      if (result.success) {
        after(() => notifyBookingStatusByReference(reference, 'APPROVED', appUrl));
        after(() => trackServerEvent('Demande acceptée', `${appUrl}/agency`).then(() => undefined));
        // Contrat de location : préparé après la réponse (jamais généré automatiquement ; sans effet si l'agence n'a pas de modèle actif)
        after(() => prepareContractAfterApproval({ bookingId: booking.id, agencyId: booking.agency_id, actorId: auth.userId, appUrl }));
      }
      return NextResponse.json(result, { status: decisionStatus(result) });
    }

    if (action === 'reject') {
      const result = await bookingsService.rejectBooking(reference, reason, auth.userId);
      if (result.success) after(() => notifyBookingStatusByReference(reference, 'REJECTED', appUrl, reason));
      return NextResponse.json(result, { status: decisionStatus(result) });
    }

    if (action === 'propose_alternative') {
      if (!alternativeVehicleId) {
        return NextResponse.json(
          { success: false, error: 'Identifiant du véhicule alternatif requis' },
          { status: 400 }
        );
      }
      const result = await bookingsService.proposeAlternative(
        reference,
        alternativeVehicleId,
        notes,
        auth.userId
      );
      if (result.success) after(() => notifyBookingStatusByReference(reference, 'ALTERNATIVE_PROPOSED', appUrl, notes));
      return NextResponse.json(result, { status: decisionStatus(result) });
    }

    return NextResponse.json({ success: false, error: `Action ${action} non reconnue` }, { status: 400 });
  } catch (error: unknown) {
    return serverError(error, '/api/bookings/[reference]/status');
  }
}

export const POST = withObservability('/api/bookings/[reference]/status', handlePost);
