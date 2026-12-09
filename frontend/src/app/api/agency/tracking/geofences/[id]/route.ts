import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { geofenceSchema } from '@/lib/tracking/schemas';
import { parseJson, requireUuid, trackingSuccess, withTracking } from '@/lib/tracking/access';
import { deleteGeofence, saveGeofence } from '@/lib/tracking/geofence.service';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string }> };

/** PATCH /api/agency/tracking/geofences/[id] — remplace la définition de la zone et ses véhicules (tracking.manage). */
async function handlePatch(request: NextRequest, context: RouteContext) {
  return withTracking(request, 'tracking.manage', 'geofences.patch', async ({ db, agencyId }) => {
    const { id } = await context.params;
    const geofenceId = requireUuid(id);
    const body = await parseJson(geofenceSchema, request);
    await saveGeofence(db, agencyId, geofenceId, body);
    return trackingSuccess({ id: geofenceId });
  });
}

/** DELETE /api/agency/tracking/geofences/[id] — supprime la zone (les alertes passées sont conservées). */
async function handleDelete(request: NextRequest, context: RouteContext) {
  return withTracking(request, 'tracking.manage', 'geofences.delete', async ({ db, agencyId }) => {
    const { id } = await context.params;
    await deleteGeofence(db, agencyId, requireUuid(id));
    return trackingSuccess({ deleted: true });
  });
}

export const PATCH = withObservability('/api/agency/tracking/geofences/[id]', handlePatch);
export const DELETE = withObservability('/api/agency/tracking/geofences/[id]', handleDelete);
