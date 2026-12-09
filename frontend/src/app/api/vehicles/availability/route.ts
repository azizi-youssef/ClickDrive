import { logger } from '@/lib/observability/logger';
import { NextRequest, NextResponse } from 'next/server';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { isValidDateOnly } from '@/lib/utils/date-only';
import { AvailabilityValidationError, isUuid } from '@/lib/availability/status';
import { withObservability } from '@/lib/observability/api';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Une indication de carte peut avoir quelques secondes de retard : la même URL (mêmes véhicules, mêmes dates) est
 * partagée 30 s par le réseau, ce qui évite un appel à la base par visiteur de l'accueil. La carte de réservation de la
 * fiche (sans cache) et le serveur à l'envoi de la demande restent les juges de la disponibilité.
 */
const SHARED_30S = { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60' };

/** Une page de cartes en compte au plus quelques dizaines de véhicules : borne large, jamais le catalogue entier */
const MAX_IDS = 60;

/**
 * Disponibilité de plusieurs véhicules sur une période, pour la pastille « Disponible / Indisponible pour ces
 * dates » des cartes (accueil, listes). Paramètres : startDate, endDate (AAAA-MM-JJ), ids (identifiants séparés
 * par des virgules). Réponse : { available: { [id]: boolean } }. Quelques centaines d'octets, contre la liste
 * complète des véhicules de /api/vehicles. Lecture impossible : 503, non mis en cache (jamais « disponible » par défaut).
 */
async function handleGet(req: NextRequest) {
  const startDate = req.nextUrl.searchParams.get('startDate');
  const endDate = req.nextUrl.searchParams.get('endDate');
  const ids = (req.nextUrl.searchParams.get('ids') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  if (
    !startDate ||
    !endDate ||
    !isValidDateOnly(startDate) ||
    !isValidDateOnly(endDate) ||
    startDate >= endDate ||
    ids.length === 0 ||
    ids.length > MAX_IDS ||
    !ids.every(isUuid)
  ) {
    return NextResponse.json(
      { success: false, error: 'La période ou la liste de véhicules est invalide.' },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const available = await vehiclesService.getAvailabilityForVehicles([...new Set(ids)], startDate, endDate);
    if (!available) {
      return NextResponse.json(
        { success: false, error: 'La disponibilité ne peut pas être vérifiée pour le moment.', data: { status: 'UNKNOWN' } },
        { status: 503, headers: { ...NO_STORE, 'Retry-After': '30' } }
      );
    }
    return NextResponse.json({ success: true, data: { available } }, { headers: SHARED_30S });
  } catch (error: unknown) {
    if (error instanceof AvailabilityValidationError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400, headers: NO_STORE });
    }
    logger.error('api_api_vehicles_availability.lookup_failed', { error });
    return NextResponse.json(
      { success: false, error: 'La disponibilité ne peut pas être vérifiée pour le moment.', data: { status: 'UNKNOWN' } },
      { status: 503, headers: { ...NO_STORE, 'Retry-After': '30' } }
    );
  }
}

export const GET = withObservability('/api/vehicles/availability', handleGet);
