import type { AccessPermission } from '@clickdrive/shared/roles';

// Module sans dépendance d'interface : importable par la page serveur comme par l'espace agence (client).
/**
 * Permission qui ouvre chaque section de l'espace agence (miroir de ce que exigent les routes API : l'affichage évite
 * les écrans d'erreur 403, la sécurité réelle reste côté API et base). Les sections « Suivi GPS » et « Contrats » ont
 * leur propre droit et ne figurent pas ici.
 */
export const SECTION_PERMISSIONS: Readonly<Record<string, AccessPermission>> = {
  overview: 'bookings.read',
  bookings: 'bookings.read',
  rentals: 'bookings.read',
  calendar: 'bookings.read',
  fleet: 'vehicles.read',
  fleet_motos: 'vehicles.read',
  add_vehicle: 'vehicles.manage',
  subscription: 'reports.read',
  customers: 'customers.read',
  finances: 'reports.read',
  analytics: 'reports.read',
  access: 'members.read',
  settings: 'agencies.read',
};

/** Permissions que la page serveur évalue pour l'espace (une seule liste : page et interface restent d'accord) */
export const WORKSPACE_PERMISSIONS: readonly AccessPermission[] = [
  ...new Set<AccessPermission>([...Object.values(SECTION_PERMISSIONS), 'bookings.manage', 'agencies.update']),
];

/** Une section est visible si aucune liste de droits n'est fournie (rôle inconnu de l'appelant) ou si son droit y figure */
export function isSectionAllowed(sectionId: string, granted: ReadonlySet<AccessPermission> | null): boolean {
  if (!granted) return true;
  const required = SECTION_PERMISSIONS[sectionId];
  return !required || granted.has(required);
}
