import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'http://localhost';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  permissions: [] as Array<{ agencyId: string; permission: string }>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  failWith: null as null | { status: number; code: string; message: string; details?: unknown },
}));

vi.mock('@/lib/auth/access-api', () => ({
  requireAgencyPermissionApi: async (agencyId: string, permission: string) => {
    mocks.permissions.push({ agencyId, permission });
    return mocks.denied
      ? { auth: null, denied: NextResponse.json({ success: false }, { status: mocks.denied }) }
      : { auth: { userId: 'user-1' }, denied: null };
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: async () => ({ ok: true }),
  checkRateLimit: () => ({ ok: true }),
}));
vi.mock('@/lib/contracts/service-shared', () => {
  class ContractServiceError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
      readonly details?: unknown
    ) {
      super(message);
    }
  }
  return { ContractServiceError };
});
vi.mock('@/lib/contracts/customer-info.service', async () => {
  const { ContractServiceError } = await import('@/lib/contracts/service-shared');
  const record = (method: string) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message, mocks.failWith.details);
    return { ok: true };
  };
  return { customerInfoService: { getRequestForAgency: record('getRequestForAgency'), submitByAgency: record('submitByAgency') } };
});

import { GET, PUT } from './route';

const ctx = (contractId = CONTRACT) => ({ params: Promise.resolve({ id: AGENCY, contractId }) });
const put = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/x`, { method: 'PUT', body: JSON.stringify(body), headers });

beforeEach(() => {
  mocks.denied = null;
  mocks.permissions = [];
  mocks.calls = [];
  mocks.failWith = null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET/PUT /contracts/[contractId]/customer-info (agence)', () => {
  it('lecture : contracts.generate, libellés des champs demandés', async () => {
    expect((await GET(new NextRequest(`${ORIGIN}/x`), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.generate' }]);
    expect(mocks.calls[0]).toEqual({ method: 'getRequestForAgency', args: [AGENCY, CONTRACT] });
    expect((await GET(new NextRequest(`${ORIGIN}/x`), ctx('x'))).status).toBe(404);
  });

  it('saisie à la place du client : agence de l’URL et utilisateur de la session transmis', async () => {
    const values = { 'customer.passport_number': 'P1234567' };
    expect((await PUT(put({ values }), ctx())).status).toBe(200);
    expect(mocks.calls[0]).toEqual({ method: 'submitByAgency', args: [AGENCY, 'user-1', CONTRACT, values] });
  });

  it('corps invalide, origine étrangère, droit manquant : refusés sans écriture ; validation du service : 422 avec les codes', async () => {
    expect((await PUT(put({}), ctx())).status).toBe(422);
    expect((await PUT(put({ values: { a: 1 } }), ctx())).status).toBe(422);
    expect((await PUT(put({ values: {}, agencyId: AGENCY }), ctx())).status).toBe(422);
    expect((await PUT(put({ values: {} }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    mocks.denied = 403;
    expect((await PUT(put({ values: {} }), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);

    mocks.denied = null;
    mocks.failWith = { status: 422, code: 'VALIDATION_FAILED', message: 'Certaines informations sont invalides.', details: { errors: { 'customer.cin': 'INVALID' } } };
    const response = await PUT(put({ values: { 'customer.cin': 'x' } }), ctx());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_FAILED', details: { errors: { 'customer.cin': 'INVALID' } } });
  });
});
