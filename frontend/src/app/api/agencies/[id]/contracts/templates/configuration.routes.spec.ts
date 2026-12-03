import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const VERSION = '44444444-4444-4444-8444-444444444444';
const BOOKING = '55555555-5555-4555-8555-555555555555';
const ORIGIN = 'http://localhost';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  permissions: [] as Array<{ agencyId: string; permission: string }>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  failWith: null as null | { status: number; code: string; message: string; details?: unknown },
  failGeneric: false,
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
vi.mock('@/lib/contracts/configuration.service', async () => {
  const { ContractServiceError } = await import('@/lib/contracts/service-shared');
  const record = (method: string) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    if (mocks.failGeneric) throw new Error('relation "secret_table" does not exist');
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message, mocks.failWith.details);
    return { ok: true };
  };
  return { configurationService: { get: record('get'), save: record('save'), previewForBooking: record('previewForBooking') } };
});

import { GET as getConfiguration, PUT as putConfiguration } from './[templateId]/versions/[versionId]/configuration/route';
import { POST as preview } from './[templateId]/versions/[versionId]/preview/route';

const ctx = (id = AGENCY, templateId = TEMPLATE, versionId = VERSION) => ({ params: Promise.resolve({ id, templateId, versionId }) });
const put = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/c`, { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
const post = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/p`, { method: 'POST', body: JSON.stringify(body), headers });

beforeEach(() => {
  mocks.denied = null;
  mocks.permissions = [];
  mocks.calls = [];
  mocks.failWith = null;
  mocks.failGeneric = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET/PUT …/versions/[versionId]/configuration', () => {
  it('lecture : contracts.read ; identifiants invalides : 404', async () => {
    expect((await getConfiguration(new NextRequest(`${ORIGIN}/c`), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.read' }]);
    expect((await getConfiguration(new NextRequest(`${ORIGIN}/c`), ctx(AGENCY, 'x', VERSION))).status).toBe(404);
    expect((await getConfiguration(new NextRequest(`${ORIGIN}/c`), ctx(AGENCY, TEMPLATE, 'x'))).status).toBe(404);
  });

  it('écriture : contracts.manage, agence de l’URL et utilisateur de la session transmis ; le contenu est validé par le service', async () => {
    const body = { mappings: [], clauses: [], customization: {} };
    expect((await putConfiguration(put(body), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.manage' }]);
    expect(mocks.calls[0]).toMatchObject({ method: 'save' });
    expect(mocks.calls[0].args.slice(0, 4)).toEqual([AGENCY, 'user-1', TEMPLATE, VERSION]);
    expect(mocks.calls[0].args[4]).toEqual(body);
  });

  it('origine étrangère, droit manquant, JSON invalide, corps trop gros : refusés sans appel au service', async () => {
    expect((await putConfiguration(put({}, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    mocks.denied = 403;
    expect((await putConfiguration(put({}), ctx())).status).toBe(403);
    mocks.denied = null;
    expect((await putConfiguration(put('pas du json'), ctx())).status).toBe(400);
    expect((await putConfiguration(put({}, { origin: ORIGIN, 'content-length': String(300 * 1024) }), ctx())).status).toBe(413);
    expect(mocks.calls).toEqual([]);
  });

  it('problèmes de configuration : 422 avec la liste des points à corriger (sans donnée personnelle)', async () => {
    mocks.failWith = { status: 422, code: 'CONFIGURATION_INVALID', message: 'La configuration comporte des erreurs.', details: { issues: [{ fieldKey: 'a', message: 'Source inconnue' }] } };
    const response = await putConfiguration(put({ mappings: [], clauses: [], customization: {} }), ctx());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ success: false, code: 'CONFIGURATION_INVALID', details: { issues: [{ fieldKey: 'a' }] } });
  });

  it('erreur technique inattendue : 500 neutre, sans détail interne', async () => {
    mocks.failGeneric = true;
    const response = await putConfiguration(put({ mappings: [], clauses: [], customization: {} }), ctx());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toMatch(/secret_table/);
  });
});

describe('POST …/versions/[versionId]/preview', () => {
  it('contracts.generate ; réservation validée (UUID) ; rien d’autre accepté dans le corps', async () => {
    expect((await preview(post({ bookingId: BOOKING }), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.generate' }]);
    expect(mocks.calls[0].args).toEqual([AGENCY, TEMPLATE, VERSION, BOOKING]);
    mocks.calls = [];
    for (const body of [{ bookingId: 'x' }, {}, { bookingId: BOOKING, agencyId: AGENCY }, null]) {
      expect((await preview(post(body), ctx())).status, JSON.stringify(body)).toBe(422);
    }
    expect(mocks.calls).toEqual([]);
  });

  it('origine étrangère et droit manquant refusés ; réservation d’une autre agence : 404 du service reporté', async () => {
    expect((await preview(post({ bookingId: BOOKING }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    mocks.denied = 401;
    expect((await preview(post({ bookingId: BOOKING }), ctx())).status).toBe(401);
    mocks.denied = null;
    mocks.failWith = { status: 404, code: 'not_found', message: 'Réservation introuvable.' };
    expect((await preview(post({ bookingId: BOOKING }), ctx())).status).toBe(404);
  });
});
