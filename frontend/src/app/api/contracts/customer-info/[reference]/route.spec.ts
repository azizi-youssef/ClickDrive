import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const ORIGIN = 'http://localhost';
const REFERENCE = 'CD-2028-000123';

const mocks = vi.hoisted(() => ({
  rateLimited: false,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  failWith: null as null | { status: number; code: string; message: string; details?: unknown },
  genericFailure: false,
}));

vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: async () => (mocks.rateLimited ? { ok: false, retryAfterSec: 20 } : { ok: true }),
  checkRateLimit: () => ({ ok: true }),
  clientIpFromRequest: () => '203.0.113.7',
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
    if (mocks.genericFailure) throw new Error('relation "secret_table" does not exist');
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message, mocks.failWith.details);
    return { reference: REFERENCE, fields: [] };
  };
  return { customerInfoService: { getRequest: record('getRequest'), submitByCustomer: record('submitByCustomer') } };
});

import { signedBookingLink } from '@/lib/auth/booking-access-link';
import { GET, POST } from './route';

function signed(purpose: 'contract' | 'track' | 'review', reference = REFERENCE) {
  const link = signedBookingLink(purpose, reference)!;
  const query = new URL(link, ORIGIN).searchParams;
  return { exp: query.get('exp')!, sig: query.get('sig')! };
}

const ctx = (reference = REFERENCE) => ({ params: Promise.resolve({ reference }) });
const get = (params: { exp?: string | null; sig?: string | null }) => {
  const url = new URL(`${ORIGIN}/api/contracts/customer-info/${REFERENCE}`);
  if (params.exp) url.searchParams.set('exp', params.exp);
  if (params.sig) url.searchParams.set('sig', params.sig);
  return new NextRequest(url);
};
const post = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/api/contracts/customer-info/${REFERENCE}`, { method: 'POST', body: JSON.stringify(body), headers });

beforeEach(() => {
  mocks.rateLimited = false;
  mocks.calls = [];
  mocks.failWith = null;
  mocks.genericFailure = false;
  vi.stubEnv('BOOKING_LINK_SECRET', 'secret-de-test-contrats');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /api/contracts/customer-info/[reference]', () => {
  it('lien valide : champs demandés, jamais mis en cache', async () => {
    const response = await GET(get(signed('contract')), ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.calls).toEqual([{ method: 'getRequest', args: [REFERENCE] }]);
  });

  it('référence en minuscules : normalisée avant la vérification de la signature', async () => {
    const response = await GET(get(signed('contract')), ctx(REFERENCE.toLowerCase()));
    expect(response.status).toBe(200);
  });

  it('lien absent, falsifié, expiré, d’un autre usage (suivi, avis) ou d’une autre réservation : même réponse 403, aucun accès aux données', async () => {
    const valid = signed('contract');
    const cases = [
      get({}),
      get({ exp: valid.exp, sig: `${valid.sig}x` }),
      get({ exp: String(Math.floor(Date.now() / 1000) - 10), sig: valid.sig }),
      get(signed('track')),
      get(signed('review')),
      get(signed('contract', 'CD-2028-999999')),
    ];
    for (const request of cases) {
      const response = await GET(request, ctx());
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe('Lien invalide ou expiré.');
    }
    expect(mocks.calls).toEqual([]);
  });

  it('référence mal formée : 403 sans interroger la base ; dossier inconnu : même 403 (aucune fuite)', async () => {
    expect((await GET(get(signed('contract', 'x;drop')), ctx('x;drop'))).status).toBe(403);
    expect(mocks.calls).toEqual([]);
    mocks.failWith = { status: 404, code: 'not_found', message: 'Dossier introuvable.' };
    const response = await GET(get(signed('contract')), ctx());
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe('Lien invalide ou expiré.');
  });

  it('trop de requêtes : 429 avec Retry-After', async () => {
    mocks.rateLimited = true;
    const response = await GET(get(signed('contract')), ctx());
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('20');
    expect(mocks.calls).toEqual([]);
  });

  it('erreur technique : 500 neutre, sans détail', async () => {
    mocks.genericFailure = true;
    const response = await GET(get(signed('contract')), ctx());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toMatch(/secret_table/);
  });
});

describe('POST /api/contracts/customer-info/[reference]', () => {
  const values = { 'customer.passport_number': 'P1234567' };

  it('saisie valide : valeurs transmises au service, jamais mises en cache', async () => {
    const response = await POST(post({ ...signed('contract'), values }), ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.calls).toEqual([{ method: 'submitByCustomer', args: [REFERENCE, values] }]);
  });

  it('origine étrangère : refusée avant tout', async () => {
    expect((await POST(post({ ...signed('contract'), values }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    expect((await POST(post({ ...signed('contract'), values }, {}), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it('corps invalide ou superflu, valeurs trop longues, lien falsifié ou d’un autre usage : refusés sans écriture', async () => {
    const link = signed('contract');
    expect((await POST(post({ ...link }), ctx())).status).toBe(422);
    expect((await POST(post({ ...link, values, agencyId: 'x' }), ctx())).status).toBe(422);
    expect((await POST(post({ ...link, values: { a: 'x'.repeat(401) } }), ctx())).status).toBe(422);
    expect((await POST(post({ ...link, values: { a: 42 } }), ctx())).status).toBe(422);
    expect((await POST(post({ exp: '12', sig: 'trop-court', values }), ctx())).status).toBe(422);
    expect((await POST(post({ ...link, sig: `${link.sig}x`, values }), ctx())).status).toBe(403);
    expect((await POST(post({ ...signed('review'), values }), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it('corps trop volumineux : 413', async () => {
    const response = await POST(post({ ...signed('contract'), values }, { origin: ORIGIN, 'content-length': String(20 * 1024) }), ctx());
    expect(response.status).toBe(413);
  });

  it('erreurs de validation du service : 422 avec les codes par champ, sans la valeur saisie', async () => {
    mocks.failWith = {
      status: 422,
      code: 'VALIDATION_FAILED',
      message: 'Certaines informations sont invalides.',
      details: { errors: { 'customer.passport_number': 'INVALID' } },
    };
    const response = await POST(post({ ...signed('contract'), values: { 'customer.passport_number': 'P1' } }), ctx());
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json).toMatchObject({ success: false, code: 'VALIDATION_FAILED', details: { errors: { 'customer.passport_number': 'INVALID' } } });
    expect(JSON.stringify(json)).not.toContain('"P1"');
  });

  it('contrat qui ne collecte plus : 409 ; dossier inconnu : 403 identique à un lien invalide ; limite : 429', async () => {
    mocks.failWith = { status: 409, code: 'contract_not_collecting', message: 'Ce contrat ne demande plus d’informations.' };
    expect((await POST(post({ ...signed('contract'), values }), ctx())).status).toBe(409);
    mocks.failWith = { status: 404, code: 'not_found', message: 'Dossier introuvable.' };
    expect((await POST(post({ ...signed('contract'), values }), ctx())).status).toBe(403);
    mocks.failWith = null;
    mocks.rateLimited = true;
    expect((await POST(post({ ...signed('contract'), values }), ctx())).status).toBe(429);
  });
});
