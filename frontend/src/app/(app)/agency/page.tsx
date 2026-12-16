import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { AgencyWorkspace } from '@/components/agency/AgencyWorkspace';
import { WORKSPACE_PERMISSIONS } from '@/lib/agency/section-permissions';
import { canAccessAgencyArea, getServerAuth, hasAccessPermission } from '@/lib/auth/server';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AgencyPage() {
  // L'identité et l'appartenance viennent de la session serveur validée.
  // Aucun agencyId ou rôle n'est lu depuis le client.
  const auth = await getServerAuth();
  if (!auth || !canAccessAgencyArea(auth)) {
    redirect('/login?portal=agency&error=forbidden');
  }

  const agencyId = auth.agencyIds[0];
  if (!agencyId) {
    redirect('/login?portal=agency&error=no-agency');
  }

  // Suivi GPS : l'entrée de navigation n'apparaît que pour tracking.read (la base et l'API revérifient)
  const canViewTracking = await hasAccessPermission('tracking.read', agencyId);

  // Contrats : droits de la session, évalués côté serveur (affichage seulement ; chaque API et la base les revérifient)
  const [read, manage, generate, sign, archive] = await Promise.all(
    (['contracts.read', 'contracts.manage', 'contracts.generate', 'contracts.sign', 'contracts.archive'] as const).map((permission) =>
      hasAccessPermission(permission, agencyId)
    )
  );

  // Droits de la session dans l'agence : filtrent les menus et les boutons (affichage seulement ; API et base décident)
  const workspaceChecks = await Promise.all(WORKSPACE_PERMISSIONS.map((permission) => hasAccessPermission(permission, agencyId)));
  const grantedPermissions = WORKSPACE_PERMISSIONS.filter((_, index) => workspaceChecks[index]);

  // L'espace lit la section et la réservation ouverte dans l'adresse (useSearchParams)
  return (
    <Suspense>
    <AgencyWorkspace
      canViewTracking={canViewTracking}
      grantedPermissions={grantedPermissions}
      contractPermissions={{ read, manage, generate, sign, archive }}
      agency={{
        id: agencyId,
        name: auth.agencyName ?? 'Mon agence',
        // Valeur réelle de l'agence : « Agence vérifiée » ne s'affiche que si ClickDrive l'a vérifiée
        verified: auth.agencyVerified,
        logoUrl: auth.agencyLogoUrl,
      }}
      profile={{
        id: auth.userId,
        agencyMemberships: auth.memberships,
        role: auth.role,
        email: auth.email,
        displayName: auth.displayName,
        avatarUrl: auth.avatarUrl,
      }}
    />
    </Suspense>
  );
}

