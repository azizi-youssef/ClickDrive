import { isPlatformAdminRole } from '@clickdrive/shared/booking-state-machine';
import { NextResponse } from 'next/server';
import { getServerAuth } from '@/lib/auth/server';

/** Bloque la requête si l'utilisateur n'est pas admin plateforme. */
export async function requirePlatformAdminApi(): Promise<NextResponse | null> {
  const auth = await getServerAuth();
  // 401 sans session (le client doit se reconnecter), 403 avec une session sans droit : même convention que les autres barrières
  if (!auth) return NextResponse.json({ success: false, error: 'Authentification requise' }, { status: 401 });
  if (!isPlatformAdminRole(auth.role)) {
    return NextResponse.json({ success: false, error: 'Accès refusé' }, { status: 403 });
  }
  return null;
}
