import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { addDateDays, formatLocalDate, isValidDateOnly } from '@/lib/utils/date-only';
import { AvailabilityValidationError } from '@/lib/availability/status';
import { CALENDAR_HORIZON_DAYS } from '@/lib/availability/ranges';

type Ctx = { params: Promise<{ ref: string }> };

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Fenêtre maximale demandée (un an de calendrier + marge) : une requête ne peut pas réclamer des années de réservations */
const MAX_WINDOW_DAYS = 400;

/**
 * Jours déjà occupés d'un véhicule (slug ou identifiant), pour les griser dans le calendrier de réservation.
 * Réponse : { from, to, closed, ranges: [{ start, end }] }, dates AAAA-MM-JJ aux bornes incluses.
 * Aucune donnée de client ni de réservation n'est exposée : uniquement des plages de dates. Lecture
 * impossible : 503, jamais une liste vide qui ferait croire que tout est libre (le serveur re-vérifie de toute façon la
 * disponibilité à l'envoi de la demande).
 */
async function handleGet(req: NextRequest, context: Ctx) {
  const { ref } = await context.params;
  const from = req.nextUrl.searchParams.get('from') ?? formatLocalDate(new Date());
  const to = req.nextUrl.searchParams.get('to') ?? (isValidDateOnly(from) ? addDateDays(from, CALENDAR_HORIZON_DAYS) : '');

  const validWindow =
    isValidDateOnly(from) &&
    isValidDateOnly(to) &&
    from <= to &&
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 <= MAX_WINDOW_DAYS;
  if (!validWindow) {
    return NextResponse.json(
      { success: false, error: 'La période demandée est invalide.' },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const vehicle =
      (await vehiclesService.getVehicleBySlug(ref)) ??
      (await vehiclesService.getVehicleById(ref));
    if (!vehicle) {
      return NextResponse.json(
        { success: false, error: 'Véhicule introuvable.' },
        { status: 404, headers: NO_STORE }
      );
    }

    const result = await vehiclesService.getUnavailableRanges(vehicle.id, { from, to });
    if (result.status === 'UNKNOWN') {
      return NextResponse.json(
        { success: false, error: 'Les jours réservés ne peuvent pas être chargés pour le moment.', data: { status: 'UNKNOWN' } },
        { status: 503, headers: { ...NO_STORE, 'Retry-After': '30' } }
      );
    }
    return NextResponse.json(
      { success: true, data: { from, to, closed: result.closed, ranges: result.ranges } },
      { headers: NO_STORE }
    );
  } catch (error: unknown) {
    if (error instanceof AvailabilityValidationError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400, headers: NO_STORE });
    }
    logger.error('api_api_vehicles_ref.unavailable_dates_lookup_failed', { error });
    return NextResponse.json(
      { success: false, error: 'Les jours réservés ne peuvent pas être chargés pour le moment.', data: { status: 'UNKNOWN' } },
      { status: 503, headers: { ...NO_STORE, 'Retry-After': '30' } }
    );
  }
}

export const GET = withObservability('/api/vehicles/[ref]/unavailable-dates', handleGet);
