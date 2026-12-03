import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'http://localhost';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  permissions: [] as Array<{ agencyId: string; permission: string }>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  failWith: null as null | { status: number; code: string; message: string },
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
vi.mock('@/lib/contracts/signature.service', async () => {
  const { ContractServiceError } = await import('@/lib/contracts/service-shared');
  const record = (method: string, result: unknown) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    if (mocks.failWith) throw new ContractServiceError(mocks.failWith.status, mocks.failWith.code, mocks.failWith.message);
    return result;
  };
  return {
    signatureService: {
      confirmSigned: record('confirmSigned', { status: 'SIGNED' }),
      lifecycle: record('lifecycle', { status: 'VOIDED' }),
      document: record('document', { bytes: new Uint8Array([37, 80, 68, 70]), contentType: 'application/pdf', fileName: 'contrat-CT-1.pdf' }),
    },
  };
});

import { POST as postSigned } from './signed/route';
import { POST as postLifecycle } from './lifecycle/route';
import { GET as getDocument } from './document/route';

const ctx = (contractId = CONTRACT) => ({ params: Promise.resolve({ id: AGENCY, contractId }) });

function uploadRequest(fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array([37, 80, 68, 70])], 'signe.pdf', { type: 'application/pdf' }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new NextRequest(`${ORIGIN}/x`, { method: 'POST', body: form, headers });
}
const json = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/x`, { method: 'POST', body: JSON.stringify(body), headers });

beforeEach(() => {
  mocks.denied = null;
  mocks.permissions = [];
  mocks.calls = [];
  mocks.failWith = null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('POST /contracts/[contractId]/signed', () => {
  it('signature : droit contracts.sign, confirmation explicite transmise, agence de l’URL et utilisateur de la session', async () => {
    const response = await postSigned(uploadRequest({ confirmed: 'true' }), ctx());
    expect(response.status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.sign' }]);
    expect(mocks.calls[0].method).toBe('confirmSigned');
    expect(mocks.calls[0].args[0]).toMatchObject({ agencyId: AGENCY, actorId: 'user-1', contractId: CONTRACT, confirmed: true });
  });

  it('sans confirmation, avec champ superflu, origine étrangère ou droit manquant : refusé sans écriture', async () => {
    expect((await postSigned(uploadRequest({}), ctx())).status).toBe(422);
    expect((await postSigned(uploadRequest({ confirmed: 'false' }), ctx())).status).toBe(422);
    expect((await postSigned(uploadRequest({ confirmed: 'true', agencyId: AGENCY }), ctx())).status).toBe(422);
    expect((await postSigned(uploadRequest({ confirmed: 'true' }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
    expect((await postSigned(uploadRequest({ confirmed: 'true' }), ctx('x'))).status).toBe(404);
    mocks.denied = 403;
    expect((await postSigned(uploadRequest({ confirmed: 'true' }), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it('contrat déjà signé : 409 avec le code du service', async () => {
    mocks.failWith = { status: 409, code: 'already_signed', message: 'Ce contrat est déjà signé.' };
    const response = await postSigned(uploadRequest({ confirmed: 'true' }), ctx());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'already_signed' });
  });
});

describe('POST /contracts/[contractId]/lifecycle', () => {
  it('annulation motivée : droit contracts.archive ; motif obligatoire', async () => {
    expect((await postLifecycle(json({ action: 'void', reason: 'Erreur de saisie' }), ctx())).status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.archive' }]);
    expect(mocks.calls[0].args[0]).toMatchObject({ action: 'void', reason: 'Erreur de saisie', actorId: 'user-1' });
    expect((await postLifecycle(json({ action: 'void' }), ctx())).status).toBe(422);
    expect((await postLifecycle(json({ action: 'void', reason: 'ab' }), ctx())).status).toBe(422);
    expect((await postLifecycle(json({ action: 'delete' }), ctx())).status).toBe(422);
  });

  it('archivage sans motif ; origine étrangère refusée', async () => {
    expect((await postLifecycle(json({ action: 'archive' }), ctx())).status).toBe(200);
    expect((await postLifecycle(json({ action: 'archive' }, { origin: 'https://pirate.invalid' }), ctx())).status).toBe(403);
  });
});

describe('GET /contracts/[contractId]/document', () => {
  it('PDF servi sans cache, sans devinette de type, droit contracts.read', async () => {
    const response = await getDocument(new NextRequest(`${ORIGIN}/x?kind=signed`), ctx());
    expect(response.status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.read' }]);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Disposition')).toContain('inline');
    expect(mocks.calls[0]).toEqual({ method: 'document', args: [AGENCY, CONTRACT, 'signed'] });
  });

  it('téléchargement, paramètre invalide, droit manquant', async () => {
    const download = await getDocument(new NextRequest(`${ORIGIN}/x?download=1`), ctx());
    expect(download.headers.get('Content-Disposition')).toContain('attachment');
    expect((await getDocument(new NextRequest(`${ORIGIN}/x?kind=../../etc`), ctx())).status).toBe(422);
    mocks.denied = 403;
    mocks.calls = [];
    expect((await getDocument(new NextRequest(`${ORIGIN}/x`), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });
});
