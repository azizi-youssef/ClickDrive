import { apiFail } from '@/lib/api/response';
import { isPlatformAdminRole } from '@clickdrive/shared/booking-state-machine';
import { NextResponse } from 'next/server';
import { getServerAuth } from '@/lib/auth/server';

/** Bloque la requête si l'utilisateur n'est pas admin plateforme. */
export async function requirePlatformAdminApi(): Promise<NextResponse | null> {
  const auth = await getServerAuth();
  // 401 sans session (le client doit se reconnecter), 403 avec une session sans droit : même convention que les autres barrières
  if (!auth) return apiFail('Authentification requise', 401);
  if (!isPlatformAdminRole(auth.role)) {
    return apiFail('Accès refusé', 403);
  }
  return null;
}
