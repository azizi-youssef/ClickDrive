import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const BOOKING = '55555555-5555-4555-8555-555555555555';
const ORIGIN = 'http://localhost';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  permissions: [] as Array<{ agencyId: string; permission: string }>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  createResult: { contractId: 'c1', reference: 'CTR-1', status: 'PENDING_CUSTOMER_INFO', created: true },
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

vi.mock('@/lib/contracts/contracts.service', async () => {
  const { ContractServiceError } = await import('@/lib/contracts/service-shared');
  const record = (method: string, value: () => unknown) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message, mocks.failWith.details);
    return value();
  };
  return {
    contractsService: {
      create: record('create', () => mocks.createResult),
      list: record('list', () => []),
      get: record('get', () => ({ id: CONTRACT, events: [] })),
    },
  };
});
vi.mock('@/lib/contracts/generation.service', async () => {
  const { ContractServiceError } = await import('@/lib/contracts/service-shared');
  const record = (method: string) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message, mocks.failWith.details);
    return { ok: true };
  };
  return { generationService: { evaluate: record('evaluate'), generate: record('generate'), advance: record('advance'), fileUrl: record('fileUrl') } };
});

import { GET as list, POST as create } from './route';
import { GET as detail } from './[contractId]/route';
import { POST as act } from './[contractId]/actions/route';
import { GET as file } from './[contractId]/file/route';

const ctx = (contractId = CONTRACT, id = AGENCY) => ({ params: Promise.resolve({ id, contractId }) });
const post = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/x`, { method: 'POST', body: JSON.stringify(body), headers });
const get = (query = '') => new NextRequest(`${ORIGIN}/x${query}`);

beforeEach(() => {
  mocks.denied = null;
  mocks.permissions = [];
  mocks.calls = [];
  mocks.failWith = null;
  mocks.createResult = { contractId: 'c1', reference: 'CTR-1', status: 'PENDING_CUSTOMER_INFO', created: true };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /contracts', () => {
  it('contracts.read ; filtres validés (réservation en UUID, statut connu)', async () => {
    expect((await list(get(`?bookingId=${BOOKING}&status=GENERATED`), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.read' }]);
    expect(mocks.calls[0].args[1]).toMatchObject({ bookingId: BOOKING, status: 'GENERATED' });
    mocks.calls = [];
    expect((await list(get('?bookingId=x'), ctx())).status).toBe(422);
    expect((await list(get('?status=HACK'), ctx())).status).toBe(422);
    expect(mocks.calls).toEqual([]);
  });

  it('non autorisé : aucune lecture', async () => {
    mocks.denied = 403;
    expect((await list(get(), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });
});

describe('POST /contracts', () => {
  it('création : 201 la première fois, 200 au rejeu ; contracts.generate ; clé d’idempotence transmise', async () => {
    const created = await create(post({ bookingId: BOOKING, language: 'fr' }, { origin: ORIGIN, 'idempotency-key': 'cle-unique-123' }), ctx());
    expect(created.status).toBe(201);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.generate' }]);
    expect(mocks.calls[0].args[0]).toMatchObject({ agencyId: AGENCY, actorId: 'user-1', bookingId: BOOKING, language: 'fr', idempotencyKey: 'cle-unique-123' });

    mocks.createResult = { ...mocks.createResult, created: false };
    expect((await create(post({ bookingId: BOOKING }), ctx())).status).toBe(200);
  });

  it('corps ou en-têtes invalides, origine étrangère, droit manquant : refusés avant le service', async () => {
    expect((await create(post({ bookingId: 'x' }), ctx())).status).toBe(422);
    expect((await create(post({ bookingId: BOOKING, language: 'zz' }), ctx())).status).toBe(422);
    expect((await create(post({ bookingId: BOOKING, agencyId: AGENCY }), ctx())).status).toBe(422);
    expect((await create(post({ bookingId: BOOKING }, { origin: ORIGIN, 'idempotency-key': 'court' }), ctx())).status).toBe(422);
    expect((await create(post({ bookingId: BOOKING }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    mocks.denied = 401;
    expect((await create(post({ bookingId: BOOKING }), ctx())).status).toBe(401);
    expect(mocks.calls).toEqual([]);
  });

  it('règles métier de la base reportées : aucun modèle actif, réservation non éligible, réservation inconnue', async () => {
    mocks.failWith = { status: 409, code: 'no_template', message: 'Aucun modèle de contrat actif.' };
    const response = await create(post({ bookingId: BOOKING }), ctx());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'no_template' });
    mocks.failWith = { status: 404, code: 'not_found', message: 'Réservation introuvable.' };
    expect((await create(post({ bookingId: BOOKING }), ctx())).status).toBe(404);
  });
});

describe('GET /contracts/[contractId]', () => {
  it('détail : contracts.read, identifiant validé', async () => {
    expect((await detail(get(), ctx())).status).toBe(200);
    expect((await detail(get(), ctx('x'))).status).toBe(404);
    expect(mocks.permissions[0]).toEqual({ agencyId: AGENCY, permission: 'contracts.read' });
  });
});

describe('POST /contracts/[contractId]/actions', () => {
  it('chaque action appelle sa méthode avec l’agence de l’URL et l’utilisateur de la session', async () => {
    for (const action of ['evaluate', 'generate', 'regenerate', 'mark_review', 'mark_ready_for_signature']) {
      expect((await act(post({ action }), ctx())).status, action).toBe(200);
    }
    expect(mocks.calls.map((call) => call.method)).toEqual(['evaluate', 'generate', 'generate', 'advance', 'advance']);
    expect(mocks.calls[2].args).toEqual([AGENCY, 'user-1', CONTRACT, { regenerate: true }]);
    expect(mocks.calls[4].args).toEqual([AGENCY, 'user-1', CONTRACT, 'ready_for_signature']);
    expect(mocks.permissions.every((p) => p.permission === 'contracts.generate')).toBe(true);
  });

  it('signature, annulation, archivage ou champ superflu : refusés ici (droits distincts)', async () => {
    for (const body of [{ action: 'sign' }, { action: 'void' }, { action: 'archive' }, { action: 'generate', agencyId: AGENCY }, {}, null]) {
      expect((await act(post(body), ctx())).status, JSON.stringify(body)).toBe(422);
    }
    expect(mocks.calls).toEqual([]);
  });

  it('origine étrangère et droit manquant refusés ; champs manquants : 409 avec la liste', async () => {
    expect((await act(post({ action: 'generate' }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    mocks.denied = 403;
    expect((await act(post({ action: 'generate' }), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
    mocks.denied = null;
    mocks.failWith = { status: 409, code: 'missing_required_fields', message: 'Des informations manquent.', details: { missing: [{ fieldKey: 'customer.cin', label: 'N° de CIN' }] } };
    const response = await act(post({ action: 'generate' }), ctx());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'missing_required_fields', details: { missing: [{ fieldKey: 'customer.cin' }] } });
  });

  it('erreur technique inattendue : 500 neutre', async () => {
    mocks.failWith = null;
    const { generationService } = await import('@/lib/contracts/generation.service');
    vi.spyOn(generationService, 'generate').mockRejectedValueOnce(new Error('relation "contracts_secret" does not exist'));
    const response = await act(post({ action: 'generate' }), ctx());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toMatch(/contracts_secret/);
  });
});

describe('GET /contracts/[contractId]/file', () => {
  it('lien temporaire : contracts.read, disposition validée, jamais mis en cache', async () => {
    const response = await file(get('?disposition=attachment'), ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.calls[0].args).toEqual([AGENCY, CONTRACT, 'attachment']);
    expect(mocks.permissions[0]).toEqual({ agencyId: AGENCY, permission: 'contracts.read' });
    expect((await file(get('?disposition=evil'), ctx())).status).toBe(422);
    expect((await file(get(), ctx('x'))).status).toBe(404);
  });

  it('non autorisé : aucun lien émis', async () => {
    mocks.denied = 403;
    expect((await file(get(), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });
});
