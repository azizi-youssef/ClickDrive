import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { isPlatformAdminRole } from '@clickdrive/shared/booking-state-machine';
import { getServerAuth } from '@/lib/auth/server';
import { createClient } from '@/lib/supabase/server';
import { TrackingError } from '@/lib/tracking/errors';
import { parseJson, trackingErrorResponse, trackingFailure, trackingSuccess } from '@/lib/tracking/access';
import { deviceProvisionSchema, deviceUnprovisionSchema, uuidSchema } from '@/lib/tracking/schemas';
import { listProvisionedDevices, provisionDevice, unprovisionDevice } from '@/lib/tracking/tracking.service';

export const dynamic = 'force-dynamic';

async function superAdminClient(): Promise<NonNullable<Awaited<ReturnType<typeof createClient>>> | NextResponse> {
  let db: Awaited<ReturnType<typeof createClient>>;
  try {
    db = await createClient();
  } catch {
    return trackingFailure(503, 'SERVICE_UNAVAILABLE', 'Service temporairement indisponible.');
  }
  if (!db) return trackingFailure(503, 'SERVICE_UNAVAILABLE', 'Service temporairement indisponible.');
  const auth = await getServerAuth();
  if (!auth) return trackingFailure(401, 'UNAUTHENTICATED', 'Authentification requise.');
  // Première barrière ; la base revérifie is_super_admin() dans chaque fonction
  if (!isPlatformAdminRole(auth.role)) return trackingFailure(403, 'FORBIDDEN', 'Accès refusé.');
  return db;
}

/** GET /api/admin/tracking/devices?agency_id=… — appareils attribués à une agence (Super Admin). */
async function handleGet(request: NextRequest) {
  const client = await superAdminClient();
  if (client instanceof NextResponse) return client;
  try {
    const parsed = uuidSchema.safeParse(new URL(request.url).searchParams.get('agency_id'));
    if (!parsed.success) throw new TrackingError(422, 'VALIDATION', 'agency_id invalide.');
    return trackingSuccess({ devices: await listProvisionedDevices(client, parsed.data) });
  } catch (error) {
    return trackingErrorResponse(error, 'devices.list');
  }
}

/**
 * POST /api/admin/tracking/devices — la plateforme attribue un appareil (fournisseur + identifiant) à une agence,
 * au moment où elle le provisionne chez le fournisseur. Sans cela, l'agence ne peut pas l'enregistrer.
 */
async function handlePost(request: NextRequest) {
  const client = await superAdminClient();
  if (client instanceof NextResponse) return client;
  try {
    const body = await parseJson(deviceProvisionSchema, request);
    await provisionDevice(client, body);
    return trackingSuccess({ provisioned: true }, { status: 201 });
  } catch (error) {
    return trackingErrorResponse(error, 'devices.provision');
  }
}

/** DELETE /api/admin/tracking/devices — retire l'attribution (refusée tant que l'appareil est enregistré). */
async function handleDelete(request: NextRequest) {
  const client = await superAdminClient();
  if (client instanceof NextResponse) return client;
  try {
    const body = await parseJson(deviceUnprovisionSchema, request);
    await unprovisionDevice(client, body.provider, body.external_device_id);
    return trackingSuccess({ unprovisioned: true });
  } catch (error) {
    return trackingErrorResponse(error, 'devices.unprovision');
  }
}

export const GET = withObservability('/api/admin/tracking/devices', handleGet);
export const POST = withObservability('/api/admin/tracking/devices', handlePost);
export const DELETE = withObservability('/api/admin/tracking/devices', handleDelete);
