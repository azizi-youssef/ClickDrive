import { apiFail } from '@/lib/api/response';
import { NextResponse } from 'next/server';
import type { AccessPermission } from '@clickdrive/shared/roles';
import { getServerAuth, hasAccessPermission, type ServerAuthContext } from '@/lib/auth/server';

export type AccessGate =
  | { auth: ServerAuthContext; denied: null }
  | { auth: null; denied: NextResponse };

export async function requireAgencyPermissionApi(
  agencyId: string,
  permission: AccessPermission
): Promise<AccessGate> {
  const auth = await getServerAuth();
  if (!auth) {
    return {
      auth: null,
      denied: apiFail('Authentification requise', 401),
    };
  }

  if (!(await hasAccessPermission(permission, agencyId))) {
    return {
      auth: null,
      denied: apiFail('Accès refusé', 403),
    };
  }
  return { auth, denied: null };
}

export async function requirePlatformPermissionApi(
  permission: AccessPermission
): Promise<AccessGate> {
  const auth = await getServerAuth();
  if (!auth) {
    return {
      auth: null,
      denied: apiFail('Authentification requise', 401),
    };
  }

  if (!(await hasAccessPermission(permission))) {
    return {
      auth: null,
      denied: apiFail('Accès refusé', 403),
    };
  }
  return { auth, denied: null };
}
