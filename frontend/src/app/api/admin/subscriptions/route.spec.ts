import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  calls: [] as string[],
  statsError: null as Error | null,
  manageInputs: [] as Array<Record<string, unknown>>,
  manageResult: { success: true, subscription: { agency_id: 'a1' } } as { success: boolean; error?: string; code?: string; subscription?: unknown },
}));

vi.mock('@/lib/auth/access-api', () => ({
  requirePlatformPermissionApi: async () => ({
    auth: mocks.denied ? null : { userId: 'admin-1' },
    denied: mocks.denied ? NextResponse.json({ success: false }, { status: mocks.denied }) : null,
  }),
}));

vi.mock('@/lib/services/subscription.service', () => ({
  subscriptionService: {
    getAllAgencySubscriptions: async () => {
      mocks.calls.push('list');
      return [{ agency_id: 'a1' }];
    },
    getSubscriptionStats: async () => {
      mocks.calls.push('stats');
      if (mocks.statsError) throw mocks.statsError;
      return { monthlyRecurringRevenue: 800, activeSubscribers: 2, totalAgencies: 5, fleetCapacityTotal: 4, plansDistribution: [] };
    },
    getSubscriptionPlans: async () => {
      mocks.calls.push('plans');
      return [];
    },
    manageAgencySubscription: async (input: Record<string, unknown>, adminId: string) => {
      mocks.manageInputs.push({ ...input, adminId });
      return mocks.manageResult;
    },
  },
}));

import { GET, PATCH } from './route';

const get = (query = '') => GET(new NextRequest(`http://localhost/api/admin/subscriptions${query}`));

beforeEach(() => {
  mocks.denied = null;
  mocks.calls = [];
  mocks.statsError = null;
  mocks.manageInputs = [];
  mocks.manageResult = { success: true, subscription: { agency_id: 'a1' } };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /api/admin/subscriptions', () => {
  it('?only=stats : statistiques seules, la liste des agences n’est pas construite', async () => {
    const response = await get('?only=stats');
    expect(response.status).toBe(200);
    expect(mocks.calls).toEqual(['stats']);
    expect(await response.json()).toEqual({
      success: true,
      data: { stats: { monthlyRecurringRevenue: 800, activeSubscribers: 2, totalAgencies: 5, fleetCapacityTotal: 4, plansDistribution: [] } },
    });
  });

  it('sans paramètre : liste, statistiques et formules (pages Finance et Agences)', async () => {
    const body = await (await get()).json();
    expect(new Set(mocks.calls)).toEqual(new Set(['list', 'stats', 'plans']));
    expect(Object.keys(body.data).sort()).toEqual(['plans', 'stats', 'subscriptions']);
  });

  it('droit refusé : aucune lecture', async () => {
    mocks.denied = 403;
    expect((await get('?only=stats')).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it('erreur de calcul : 500 neutre', async () => {
    mocks.statsError = new Error('Not authorized to read subscription statistics');
    const response = await get('?only=stats');
    expect(response.status).toBe(500);
    expect((await response.json()).error).not.toMatch(/Not authorized/);
  });
});

const AGENCY = '11111111-1111-4111-8111-111111111111';
const patch = (body: unknown) =>
  PATCH(
    new NextRequest('http://localhost/api/admin/subscriptions', {
      method: 'PATCH',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );

describe('PATCH /api/admin/subscriptions', () => {
  it('paiement enregistré : l’administrateur connecté est transmis à la transaction', async () => {
    const response = await patch({ action: 'record_payment', agencyId: AGENCY, paymentReference: 'VIR-1', months: 2 });
    expect(response.status).toBe(200);
    expect(mocks.manageInputs[0]).toMatchObject({ action: 'record_payment', agencyId: AGENCY, paymentReference: 'VIR-1', months: 2, adminId: 'admin-1' });
  });

  it('changement direct sans motif, paiement sans référence, action inconnue : refusés avant la base', async () => {
    expect((await patch({ action: 'change_plan', agencyId: AGENCY, planSlug: 'pro' })).status).toBe(422);
    expect((await patch({ action: 'record_payment', agencyId: AGENCY, paymentReference: '' })).status).toBe(422);
    expect((await patch({ action: 'drop_database', agencyId: AGENCY })).status).toBe(422);
    // ancien format sans action ni motif
    expect((await patch({ planSlug: 'pro', agencyId: AGENCY })).status).toBe(422);
    expect(mocks.manageInputs).toEqual([]);
  });

  it('JSON invalide : 400 ; droit refusé : aucune action', async () => {
    expect((await patch('pas du json')).status).toBe(400);
    mocks.denied = 403;
    expect((await patch({ action: 'cancel', agencyId: AGENCY, reason: 'Départ' })).status).toBe(403);
    expect(mocks.manageInputs).toEqual([]);
  });

  it('refus métier de la base (flotte trop grande) : 400 avec le message', async () => {
    mocks.manageResult = { success: false, error: 'La flotte actuelle (20 véhicules) dépasse la capacité de cette formule (15).', code: 'fleet_exceeds_plan' };
    const response = await patch({ action: 'change_plan', agencyId: AGENCY, planSlug: 'starter', reason: 'Rétrogradation' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/dépasse la capacité/);
  });

  it('agence introuvable : 404', async () => {
    mocks.manageResult = { success: false, error: 'Agence introuvable.', code: 'not_found' };
    expect((await patch({ action: 'cancel', agencyId: AGENCY, reason: 'Départ' })).status).toBe(404);
  });
});
