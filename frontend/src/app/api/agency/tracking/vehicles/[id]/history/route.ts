import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { encodeCursor, historyQuerySchema } from '@/lib/tracking/schemas';
import { parseQuery, requireUuid, trackingSuccess, withTracking } from '@/lib/tracking/access';
import { fetchVehicleHistory } from '@/lib/tracking/location.service';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/agency/tracking/vehicles/[id]/history?from&to&limit&cursor — positions historisées.
 * Période bornée à 31 jours, 1 000 points par page (curseur), consultation journalisée dans l'audit par la base.
 */
async function handleGet(request: NextRequest, context: RouteContext) {
  return withTracking(request, 'tracking.read', 'vehicles.history', async ({ db, agencyId }) => {
    const { id } = await context.params;
    const vehicleId = requireUuid(id);
    const query = parseQuery(historyQuerySchema, request);

    const page = await fetchVehicleHistory(db, agencyId, vehicleId, query);
    // La consultation est journalisée par la fonction SQL elle-même (même transaction, après les contrôles d'accès)
    return trackingSuccess(
      { points: page.points, limit: page.limit },
      { meta: { next_cursor: page.next_cursor ? encodeCursor(page.next_cursor) : null } }
    );
  });
}

export const GET = withObservability('/api/agency/tracking/vehicles/[id]/history', handleGet);
