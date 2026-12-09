import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: async () => null,
  createPublicClient: () => null,
  createClient: async () => null,
}));

import { planForVehicleCount, resolveEffectiveCapacity, subscriptionService } from './subscription.service';

const plans = [
  { id: 'p1', slug: 'starter', name: 'Starter', max_vehicles: 15 },
  { id: 'p2', slug: 'pro', name: 'Pro', max_vehicles: 25 },
  { id: 'p3', slug: 'business', name: 'Business', max_vehicles: 35 },
  { id: 'p4', slug: 'unlimited', name: 'Premium', max_vehicles: 45 },
];

describe('Règle de capacité (identique au trigger enforce_vehicle_capacity)', () => {
  it.each([
    [0, 'starter'],
    [15, 'starter'],
    [16, 'pro'],
    [25, 'pro'],
    [35, 'business'],
    [36, 'unlimited'],
    [45, 'unlimited'],
    [46, 'unlimited'], // au-delà de toutes les formules : la plus grande (plafond atteint)
  ])('%i véhicules → palier %s', (count, slug) => {
    expect(planForVehicleCount(count, plans)?.slug).toBe(slug);
  });

  it('le palier suit la capacité des formules : plus aucun seuil codé en dur', () => {
    const edited = plans.map((plan) => (plan.slug === 'starter' ? { ...plan, max_vehicles: 10 } : plan.slug === 'pro' ? { ...plan, max_vehicles: 20 } : plan));
    expect(planForVehicleCount(10, edited)?.slug).toBe('starter');
    expect(planForVehicleCount(11, edited)?.slug).toBe('pro');
    expect(planForVehicleCount(21, edited)?.slug).toBe('business');
    expect(resolveEffectiveCapacity(null, 12, edited)).toMatchObject({ maxVehicles: 20, deduced: true });
  });

  it('une formule sans plafond (null) couvre tout, en dernier', () => {
    const open = [...plans.slice(0, 3), { id: 'p4', slug: 'unlimited', name: 'Premium', max_vehicles: null }];
    expect(planForVehicleCount(500, open)?.slug).toBe('unlimited');
    expect(planForVehicleCount(30, open)?.slug).toBe('business');
  });

  it('formule du palier désactivée : aucune capacité déduite (refus, comme le trigger SQL)', () => {
    const inactiveStarter = plans.map((plan) => (plan.slug === 'starter' ? { ...plan, is_active: false } : plan));
    expect(resolveEffectiveCapacity(null, 3, inactiveStarter)).toBeNull();
    expect(resolveEffectiveCapacity(null, 16, inactiveStarter)).toMatchObject({ maxVehicles: 25, deduced: true });
  });

  it('aucune formule : null (l’appelant refuse, fail-closed)', () => {
    expect(planForVehicleCount(3, [])).toBeNull();
  });

  it.each(['ACTIVE', 'TRIAL', 'PAST_DUE'])('abonnement %s : la formule de l’abonnement fixe la limite', (status) => {
    expect(resolveEffectiveCapacity({ status, custom_vehicle_limit: null, plan: plans[1] }, 3, plans)).toEqual({
      plan: plans[1],
      maxVehicles: 25,
      deduced: false,
    });
  });

  it('custom_vehicle_limit prioritaire sur la limite de la formule', () => {
    expect(resolveEffectiveCapacity({ status: 'ACTIVE', custom_vehicle_limit: 18, plan: plans[0] }, 3, plans)?.maxVehicles).toBe(18);
  });

  it.each(['CANCELLED', 'EXPIRED'])('abonnement %s : traité comme une absence d’abonnement (palier déduit)', (status) => {
    expect(resolveEffectiveCapacity({ status, custom_vehicle_limit: 40, plan: plans[3] }, 3, plans)).toEqual({
      plan: plans[0],
      maxVehicles: 15,
      deduced: true,
    });
  });

  it('sans abonnement : palier parmi les formules en base ; aucune formule = null (fail-closed)', () => {
    expect(resolveEffectiveCapacity(null, 15, plans)?.maxVehicles).toBe(15);
    expect(resolveEffectiveCapacity(null, 15, [])).toBeNull();
  });

  it('identifiant d’agence invalide ou service-role absent : ajout refusé, vérification impossible', async () => {
    expect(await subscriptionService.canAgencyAddVehicle('not-a-uuid')).toMatchObject({ allowed: false, unavailable: true });
    expect(await subscriptionService.canAgencyAddVehicle('a1000000-0000-4000-8000-00000000000a')).toMatchObject({
      allowed: false,
      unavailable: true,
    });
  });
});
