import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const VERSION = '44444444-4444-4444-8444-444444444444';

const mocks = vi.hoisted(() => ({
  denied: null as null | number,
  permissions: [] as Array<{ agencyId: string; permission: string }>,
  rateLimited: false,
  calls: [] as Array<{ method: string; args: unknown[] }>,
}));

vi.mock('@/lib/auth/access-api', () => ({
  requireAgencyPermissionApi: async (agencyId: string, permission: string) => {
    mocks.permissions.push({ agencyId, permission });
    return mocks.denied
      ? { auth: null, denied: NextResponse.json({ success: false, error: 'refusé' }, { status: mocks.denied }) }
      : { auth: { userId: 'user-1' }, denied: null };
  },
}));

vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: async () => (mocks.rateLimited ? { ok: false, retryAfterSec: 30 } : { ok: true }),
  checkRateLimit: () => ({ ok: true }),
}));

vi.mock('@/lib/contracts/templates.service', () => {
  class ContractServiceError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string
    ) {
      super(message);
    }
  }
  const record = (method: string) => async (...args: unknown[]) => {
    mocks.calls.push({ method, args });
    return method === 'list' ? [] : { templateId: 'new', versionId: 'v1' };
  };
  return {
    ContractServiceError,
    contractTemplatesService: {
      list: record('list'),
      create: record('create'),
      addVersion: record('addVersion'),
      finalize: record('finalize'),
      activate: record('activate'),
      deactivate: record('deactivate'),
      archive: record('archive'),
      discardDraft: record('discardDraft'),
      originalUrl: record('originalUrl'),
    },
  };
});

import { GET as list, POST as create } from './route';
import { POST as addVersion } from './[templateId]/versions/route';
import { POST as act } from './[templateId]/actions/route';
import { GET as original } from './[templateId]/versions/[versionId]/original/route';

const ORIGIN = 'http://localhost';
const ctx = (extra: Record<string, string> = {}, id = AGENCY) => ({
  params: Promise.resolve({ id, templateId: '', versionId: '', ...extra }),
});

function upload(fields: Record<string, string>, file: File | null, headers: Record<string, string> = { origin: ORIGIN }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) form.set('file', file);
  return new NextRequest(`${ORIGIN}/api/agencies/${AGENCY}/contracts/templates`, { method: 'POST', body: form, headers });
}

const pdfFile = () => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1])], 'contrat.pdf', { type: 'application/pdf' });
const json = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
  new NextRequest(`${ORIGIN}/api/agencies/${AGENCY}/contracts/templates/${TEMPLATE}/actions`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers,
  });

beforeEach(() => {
  mocks.denied = null;
  mocks.permissions = [];
  mocks.rateLimited = false;
  mocks.calls = [];
});

describe('GET /contracts/templates', () => {
  it('exige contracts.read sur l’agence de l’URL ; identifiant d’agence invalide : 404 sans contrôle de droit', async () => {
    const response = await list(new NextRequest(`${ORIGIN}/x`), ctx());
    expect(response.status).toBe(200);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.read' }]);
    expect((await list(new NextRequest(`${ORIGIN}/x`), ctx({}, 'pas-un-uuid'))).status).toBe(404);
    expect(mocks.permissions).toHaveLength(1);
  });

  it('non connecté (401) ou sans droit (403) : aucune lecture', async () => {
    for (const status of [401, 403]) {
      mocks.denied = status;
      expect((await list(new NextRequest(`${ORIGIN}/x`), ctx())).status).toBe(status);
    }
    expect(mocks.calls).toEqual([]);
  });
});

describe('POST /contracts/templates', () => {
  const fields = { name: 'Contrat voiture', vehicleType: 'CAR', language: 'fr' };

  it('dépôt valide : contracts.manage, utilisateur et agence transmis au service', async () => {
    const response = await create(upload(fields, pdfFile()), ctx());
    expect(response.status).toBe(201);
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.manage' }]);
    expect(mocks.calls[0].method).toBe('create');
    expect(mocks.calls[0].args[0]).toMatchObject({ agencyId: AGENCY, actorId: 'user-1', name: 'Contrat voiture', vehicleType: 'CAR', language: 'fr' });
  });

  it('origine étrangère : refusé avant tout contrôle (CSRF)', async () => {
    const response = await create(upload(fields, pdfFile(), { origin: 'https://pirate.invalid' }), ctx());
    expect(response.status).toBe(403);
    expect(mocks.permissions).toEqual([]);
    expect(mocks.calls).toEqual([]);
  });

  it('droit manquant : refusé, le fichier n’est même pas lu', async () => {
    mocks.denied = 403;
    expect((await create(upload(fields, pdfFile()), ctx())).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it('limite de débit dépassée : 429 avec Retry-After', async () => {
    mocks.rateLimited = true;
    const response = await create(upload(fields, pdfFile()), ctx());
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('30');
    expect(mocks.calls).toEqual([]);
  });

  it('champs invalides ou fichier absent : 422 / 400, rien n’est créé', async () => {
    expect((await create(upload({ ...fields, vehicleType: 'CAMION' }, pdfFile()), ctx())).status).toBe(422);
    expect((await create(upload({ ...fields, language: 'zz' }, pdfFile()), ctx())).status).toBe(422);
    expect((await create(upload({ ...fields, name: 'x' }, pdfFile()), ctx())).status).toBe(422);
    expect((await create(upload(fields, null), ctx())).status).toBe(400);
    expect(mocks.calls).toEqual([]);
  });

  it('fichier trop gros annoncé : 413 sans lecture du corps', async () => {
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 10)], 'gros.pdf', { type: 'application/pdf' });
    const response = await create(upload(fields, big), ctx());
    expect(response.status).toBe(413);
    expect(mocks.calls).toEqual([]);
  });

  it('une agence ou un acteur fourni dans le formulaire est ignoré : seuls l’URL et la session comptent', async () => {
    await create(upload({ ...fields, agencyId: '99999999-9999-4999-8999-999999999999', actorId: 'autre' }, pdfFile()), ctx());
    expect(mocks.calls[0].args[0]).toMatchObject({ agencyId: AGENCY, actorId: 'user-1' });
    expect(mocks.calls[0].args[0]).not.toHaveProperty('agency_id');
  });
});

describe('POST /contracts/templates/[templateId]/versions et /actions', () => {
  it('nouvelle version : modèle de l’URL validé', async () => {
    const request = new NextRequest(`${ORIGIN}/v`, { method: 'POST', body: (() => { const f = new FormData(); f.set('file', pdfFile()); return f; })(), headers: { origin: ORIGIN } });
    expect((await addVersion(request, ctx({ templateId: TEMPLATE }))).status).toBe(201);
    expect(mocks.calls[0].args[0]).toMatchObject({ templateId: TEMPLATE, agencyId: AGENCY });
    expect((await addVersion(request, ctx({ templateId: 'x' }))).status).toBe(404);
  });

  it('actions : chacune appelle sa méthode ; action inconnue, champ superflu ou identifiant invalide : 422', async () => {
    expect((await act(json({ action: 'finalize', versionId: VERSION }), ctx({ templateId: TEMPLATE }))).status).toBe(200);
    expect((await act(json({ action: 'activate', versionId: VERSION }), ctx({ templateId: TEMPLATE }))).status).toBe(200);
    expect((await act(json({ action: 'deactivate' }), ctx({ templateId: TEMPLATE }))).status).toBe(200);
    expect((await act(json({ action: 'archive' }), ctx({ templateId: TEMPLATE }))).status).toBe(200);
    expect((await act(json({ action: 'discard_draft', versionId: VERSION }), ctx({ templateId: TEMPLATE }))).status).toBe(200);
    expect(mocks.calls.map((c) => c.method)).toEqual(['finalize', 'activate', 'deactivate', 'archive', 'discardDraft']);
    mocks.calls = [];
    expect((await act(json({ action: 'delete_all' }), ctx({ templateId: TEMPLATE }))).status).toBe(422);
    expect((await act(json({ action: 'archive', agencyId: 'autre' }), ctx({ templateId: TEMPLATE }))).status).toBe(422);
    expect((await act(json({ action: 'finalize', versionId: 'nope' }), ctx({ templateId: TEMPLATE }))).status).toBe(422);
    expect((await act(json({ action: 'archive' }), ctx({ templateId: 'nope' }))).status).toBe(404);
    expect(mocks.calls).toEqual([]);
  });

  it('actions : origine étrangère et droit manquant refusés', async () => {
    expect((await act(json({ action: 'archive' }, { origin: 'https://pirate.invalid' }), ctx({ templateId: TEMPLATE }))).status).toBe(403);
    mocks.denied = 403;
    expect((await act(json({ action: 'archive' }), ctx({ templateId: TEMPLATE }))).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });
});

describe('GET /contracts/templates/[templateId]/versions/[versionId]/original', () => {
  it('lien temporaire : contracts.read, identifiants validés, jamais mis en cache', async () => {
    const response = await original(new NextRequest(`${ORIGIN}/o`), ctx({ templateId: TEMPLATE, versionId: VERSION }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.permissions).toEqual([{ agencyId: AGENCY, permission: 'contracts.read' }]);
    expect((await original(new NextRequest(`${ORIGIN}/o`), ctx({ templateId: TEMPLATE, versionId: 'x' }))).status).toBe(404);
  });

  it('non autorisé : aucun lien émis', async () => {
    mocks.denied = 401;
    expect((await original(new NextRequest(`${ORIGIN}/o`), ctx({ templateId: TEMPLATE, versionId: VERSION }))).status).toBe(401);
    expect(mocks.calls).toEqual([]);
  });
});
