import { callRpc, type TrackingDb } from './rpc';
import type { TrackingSettings } from './types';

/** Paramètres de l'agence, autorisations de support plateforme. */

export async function getTrackingSettings(db: TrackingDb, agencyId: string): Promise<TrackingSettings> {
  return callRpc<TrackingSettings>(db, 'tracking_get_settings', { p_agency_id: agencyId }, { tag: 'settings-get' });
}

export async function updateTrackingSettings(db: TrackingDb, agencyId: string, changes: Record<string, unknown>): Promise<TrackingSettings> {
  return callRpc<TrackingSettings>(db, 'update_tracking_settings', { p_agency_id: agencyId, p_changes: changes }, { tag: 'settings-update' });
}

export async function grantSupportAccess(db: TrackingDb, agencyId: string, reason: string, minutes: number): Promise<string> {
  return callRpc<string>(db, 'grant_tracking_support_access', { p_agency_id: agencyId, p_reason: reason, p_minutes: minutes }, { tag: 'support-grant' });
}

export async function revokeSupportAccess(db: TrackingDb, grantId: string): Promise<void> {
  await callRpc(db, 'revoke_tracking_support_access', { p_grant_id: grantId }, { tag: 'support-revoke' });
}

/** Appareils attribués à une agence par la plateforme (Super Admin uniquement : la base revérifie) */
export async function provisionDevice(
  db: TrackingDb,
  input: { agency_id: string; provider: string; external_device_id: string; note?: string }
): Promise<void> {
  await callRpc(
    db,
    'provision_tracking_device',
    { p_agency_id: input.agency_id, p_provider: input.provider, p_external_device_id: input.external_device_id, p_note: input.note ?? null },
    { tag: 'device-provision' }
  );
}

export async function unprovisionDevice(db: TrackingDb, provider: string, externalDeviceId: string): Promise<void> {
  await callRpc(db, 'unprovision_tracking_device', { p_provider: provider, p_external_device_id: externalDeviceId }, { tag: 'device-unprovision' });
}

export async function listProvisionedDevices(db: TrackingDb, agencyId: string): Promise<unknown[]> {
  return callRpc<unknown[]>(db, 'tracking_provisioned_devices_list', { p_agency_id: agencyId }, { tag: 'device-provision-list' });
}
