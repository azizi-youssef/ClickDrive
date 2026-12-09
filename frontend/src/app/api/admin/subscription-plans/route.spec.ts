import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  inputs: [] as Array<Record<string, unknown>>,
  result: { success: true, changed: true, plans: [{ slug: 'pro', max_vehicles: 28 }] } as {
    success: boolean;
    changed?: boolean;
    plans?: unknown[];
    error?: string;
    code?: string;
  },
}));

vi.mock('@/lib/auth/access-api', () => ({
  requirePlatformPermissionApi: async () => ({
    auth: mocks.denied ? null : { userId: 'admin-1' },
    denied: mocks.denied ? NextResponse.json({ success: false }, { status: mocks.denied }) : null,
  }),
}));

vi.mock('@/lib/services/subscription.service', () => ({
  subscriptionService: {
    setPlanCapacity: async (input: Record<string, unknown>, adminId: string) => {
      mocks.inputs.push({ ...input, adminId });
      return mocks.result;
    },
  },
}));

import { PATCH } from './route';

const patch = (body: unknown) =>
  PATCH(
    new NextRequest('http://localhost/api/admin/subscription-plans', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );

const valid = { planSlug: 'pro', maxVehicles: 28, reason: 'Alignement sur l’offre commerciale' };

beforeEach(() => {
  mocks.denied = null;
  mocks.inputs = [];
  mocks.result = { success: true, changed: true, plans: [{ slug: 'pro', max_vehicles: 28 }] };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('PATCH /api/admin/subscription-plans', () => {
  it('permission plateforme refusée : refus renvoyé, rien n’est modifié', async () => {
    for (const status of [401, 403]) {
      mocks.denied = status;
      expect((await patch(valid)).status).toBe(status);
    }
    expect(mocks.inputs).toEqual([]);
  });

  it('modification valide : 200, identité de l’administrateur transmise, formules renvoyées', async () => {
    const response = await patch(valid);
    expect(response.status).toBe(200);
    expect(mocks.inputs).toEqual([{ ...valid, adminId: 'admin-1' }]);
    expect(await response.json()).toEqual({ success: true, data: { changed: true, plans: [{ slug: 'pro', max_vehicles: 28 }] } });
  });

  it.each([
    ['JSON illisible', '{pas du json', 400],
    ['capacité décimale', { ...valid, maxVehicles: 28.5 }, 422],
    ['capacité nulle', { ...valid, maxVehicles: 0 }, 422],
    ['capacité trop grande', { ...valid, maxVehicles: 10_001 }, 422],
    ['capacité en texte', { ...valid, maxVehicles: '28' }, 422],
    ['motif trop court', { ...valid, reason: 'ab' }, 422],
    ['motif absent', { planSlug: 'pro', maxVehicles: 28 }, 422],
    ['formule absente', { maxVehicles: 28, reason: 'Motif valable' }, 422],
  ])('%s : refusé avant tout accès aux données', async (_label, body, status) => {
    expect((await patch(body)).status).toBe(status);
    expect(mocks.inputs).toEqual([]);
  });

  it('règle métier refusée (ordre, agences en infraction) : 409 avec le message', async () => {
    mocks.result = { success: false, code: 'agencies_exceed', error: '1 agence(s) abonnée(s) ont déjà plus de véhicules.' };
    const response = await patch(valid);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'agencies_exceed', error: expect.stringContaining('1 agence') });
  });

  it('formule indisponible : 404', async () => {
    mocks.result = { success: false, code: 'plan_unavailable', error: 'Cette formule n’est pas disponible.' };
    expect((await patch(valid)).status).toBe(404);
  });
});
