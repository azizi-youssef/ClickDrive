import { describe, expect, it } from 'vitest';
import type { AccessPermission } from '@clickdrive/shared/roles';
import { SECTION_PERMISSIONS, WORKSPACE_PERMISSIONS, isSectionAllowed } from './section-permissions';

const granted = (...p: AccessPermission[]) => new Set<AccessPermission>(p);

describe('section-permissions', () => {
  it('sans liste de droits, toutes les sections restent proposées', () => {
    for (const id of Object.keys(SECTION_PERMISSIONS)) expect(isSectionAllowed(id, null)).toBe(true);
  });

  it('un lecteur ne voit ni statistiques, ni revenus, ni équipe, ni paramètres, ni ajout de véhicule', () => {
    const viewer = granted('vehicles.read', 'bookings.read');
    for (const id of ['analytics', 'finances', 'subscription', 'access', 'settings', 'customers', 'add_vehicle']) {
      expect(isSectionAllowed(id, viewer), id).toBe(false);
    }
    for (const id of ['overview', 'bookings', 'rentals', 'calendar', 'fleet', 'fleet_motos']) {
      expect(isSectionAllowed(id, viewer), id).toBe(true);
    }
  });

  it('un agent voit les clients mais pas les rapports', () => {
    const agent = granted('vehicles.read', 'bookings.read', 'bookings.manage', 'customers.read');
    expect(isSectionAllowed('customers', agent)).toBe(true);
    expect(isSectionAllowed('finances', agent)).toBe(false);
    expect(isSectionAllowed('analytics', agent)).toBe(false);
  });

  it('une section inconnue du tableau (GPS, contrats) n’est pas filtrée ici', () => {
    expect(isSectionAllowed('tracking', granted())).toBe(true);
  });

  it('la page évalue chaque droit exigé une seule fois, plus bookings.manage et agencies.update', () => {
    expect(new Set(WORKSPACE_PERMISSIONS).size).toBe(WORKSPACE_PERMISSIONS.length);
    expect(WORKSPACE_PERMISSIONS).toEqual(expect.arrayContaining(['bookings.manage', 'agencies.update', 'members.read']));
  });
});
