import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';

const mocks = vi.hoisted(() => ({
  uploads: [] as Array<{ path: string; contentType: string }>,
  removed: [] as string[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResult: { ok: true } as Record<string, unknown>,
  rpcError: null as null | { code: string; message: string },
  uploadError: null as null | { message: string },
  versionRow: null as null | Record<string, unknown>,
  templateRow: null as null | Record<string, unknown>,
  signed: [] as Array<{ path: string; seconds: number }>,
}));

function query(rowKey: 'versionRow' | 'templateRow') {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: mocks[rowKey], error: null }),
  };
  return chain;
}

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    storage: {
      from: () => ({
        upload: async (path: string, _body: unknown, options: { contentType: string }) => {
          if (mocks.uploadError) return { error: mocks.uploadError };
          mocks.uploads.push({ path, contentType: options.contentType });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          mocks.removed.push(...paths);
          return { error: null };
        },
        createSignedUrl: async (path: string, seconds: number) => {
          mocks.signed.push({ path, seconds });
          return { data: { signedUrl: `https://stockage.invalid/signe?p=${path}` }, error: null };
        },
      }),
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      return { data: mocks.rpcResult, error: mocks.rpcError };
    },
    from: (table: string) => query(table === 'agency_contract_template_versions' ? 'versionRow' : 'templateRow'),
  }),
}));

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => null }));

import { ContractServiceError, contractTemplatesService } from './templates.service';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const VERSION = '44444444-4444-4444-8444-444444444444';

async function pdfUpload() {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  return { bytes: await pdf.save(), fileName: 'contrat.pdf', declaredMime: 'application/pdf' };
}

async function failureOf(promise: Promise<unknown>): Promise<ContractServiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ContractServiceError) return error;
    throw error;
  }
  throw new Error('Une erreur était attendue');
}

beforeEach(() => {
  mocks.uploads = [];
  mocks.removed = [];
  mocks.rpcCalls = [];
  mocks.rpcResult = { ok: true };
  mocks.rpcError = null;
  mocks.uploadError = null;
  mocks.versionRow = null;
  mocks.templateRow = null;
  mocks.signed = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('contractTemplatesService.create', () => {
  it('valide le fichier, le dépose sous le chemin agence/modèle/version puis enregistre via la fonction transactionnelle', async () => {
    const result = await contractTemplatesService.create({
      agencyId: AGENCY,
      actorId: ACTOR,
      name: 'Contrat voiture',
      vehicleType: 'CAR',
      language: 'fr',
      upload: await pdfUpload(),
    });
    expect(mocks.uploads).toHaveLength(1);
    expect(mocks.uploads[0].path).toBe(`templates/${AGENCY}/${result.templateId}/${result.versionId}/original`);
    expect(mocks.uploads[0].contentType).toBe('application/pdf');
    expect(mocks.rpcCalls).toHaveLength(1);
    expect(mocks.rpcCalls[0]).toMatchObject({
      name: 'contract_template_create',
      args: { p_agency_id: AGENCY, p_actor_id: ACTOR, p_file_path: mocks.uploads[0].path, p_file_format: 'PDF_OVERLAY', p_page_count: 1 },
    });
    expect(String(mocks.rpcCalls[0].args.p_file_sha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(result.analysis).toMatchObject({ format: 'PDF_OVERLAY', pageCount: 1 });
    expect(mocks.removed).toEqual([]);
  });

  it('fichier invalide : refus 422 avant tout dépôt ni appel à la base', async () => {
    const error = await failureOf(
      contractTemplatesService.create({
        agencyId: AGENCY,
        actorId: ACTOR,
        name: 'Contrat',
        vehicleType: 'CAR',
        language: 'fr',
        upload: { bytes: new TextEncoder().encode('MZ pas un pdf'), fileName: 'contrat.pdf', declaredMime: 'application/pdf' },
      })
    );
    expect(error).toMatchObject({ status: 422, code: 'TYPE_MISMATCH' });
    expect(mocks.uploads).toEqual([]);
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('refus par la base (droit, agence) : le fichier déposé est supprimé, aucun orphelin', async () => {
    mocks.rpcResult = { ok: false, code: 'forbidden' };
    const error = await failureOf(
      contractTemplatesService.create({ agencyId: AGENCY, actorId: ACTOR, name: 'Contrat', vehicleType: 'CAR', language: 'fr', upload: await pdfUpload() })
    );
    expect(error).toMatchObject({ status: 403, code: 'forbidden' });
    expect(mocks.removed).toEqual([mocks.uploads[0].path]);
  });

  it('erreur technique de la base : message neutre (sans détail), fichier supprimé', async () => {
    mocks.rpcError = { code: '23505', message: 'duplicate key value violates unique constraint "secret_internal"' };
    const error = await failureOf(
      contractTemplatesService.create({ agencyId: AGENCY, actorId: ACTOR, name: 'Contrat', vehicleType: 'CAR', language: 'fr', upload: await pdfUpload() })
    );
    expect(error.status).toBe(500);
    expect(error.message).not.toMatch(/duplicate|secret_internal/);
    expect(mocks.removed).toHaveLength(1);
  });

  it('stockage indisponible : 503, aucun enregistrement', async () => {
    mocks.uploadError = { message: 'bucket not found' };
    const error = await failureOf(
      contractTemplatesService.create({ agencyId: AGENCY, actorId: ACTOR, name: 'Contrat', vehicleType: 'CAR', language: 'fr', upload: await pdfUpload() })
    );
    expect(error).toMatchObject({ status: 503 });
    expect(error.message).not.toMatch(/bucket/);
    expect(mocks.rpcCalls).toEqual([]);
  });
});

describe('contractTemplatesService — versions, actions et lien temporaire', () => {
  it('brouillon déjà ouvert : 409 et fichier supprimé', async () => {
    mocks.rpcResult = { ok: false, code: 'draft_exists' };
    const error = await failureOf(
      contractTemplatesService.addVersion({ agencyId: AGENCY, actorId: ACTOR, templateId: TEMPLATE, upload: await pdfUpload() })
    );
    expect(error).toMatchObject({ status: 409, code: 'draft_exists' });
    expect(mocks.removed).toHaveLength(1);
  });

  it('une version ou un modèle d’une autre agence est introuvable : aucune action en base', async () => {
    mocks.versionRow = null;
    expect(await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION))).toMatchObject({ status: 404 });
    expect(await failureOf(contractTemplatesService.discardDraft(AGENCY, ACTOR, TEMPLATE, VERSION))).toMatchObject({ status: 404 });
    expect(await failureOf(contractTemplatesService.originalUrl(AGENCY, TEMPLATE, VERSION))).toMatchObject({ status: 404 });
    expect(await failureOf(contractTemplatesService.activate(AGENCY, ACTOR, TEMPLATE, VERSION))).toMatchObject({ status: 404 });
    expect(mocks.rpcCalls).toEqual([]);
    expect(mocks.signed).toEqual([]);
  });

  it('abandon d’un brouillon : le fichier d’origine renvoyé par la base est supprimé', async () => {
    mocks.versionRow = { id: VERSION, original_file_path: 'x', original_file_name: 'c.pdf' };
    mocks.rpcResult = { ok: true, filePath: `templates/${AGENCY}/${TEMPLATE}/${VERSION}/original` };
    await contractTemplatesService.discardDraft(AGENCY, ACTOR, TEMPLATE, VERSION);
    expect(mocks.removed).toEqual([`templates/${AGENCY}/${TEMPLATE}/${VERSION}/original`]);
  });

  it('lien temporaire : 60 secondes, chemin lu en base (jamais fourni par le navigateur)', async () => {
    mocks.versionRow = { id: VERSION, original_file_path: `templates/${AGENCY}/${TEMPLATE}/${VERSION}/original`, original_file_name: 'contrat.docx' };
    const link = await contractTemplatesService.originalUrl(AGENCY, TEMPLATE, VERSION);
    expect(mocks.signed).toEqual([{ path: `templates/${AGENCY}/${TEMPLATE}/${VERSION}/original`, seconds: 60 }]);
    expect(link).toMatchObject({ expiresInSeconds: 60, fileName: 'contrat.docx' });
  });

  it('refus métier de la base reporté tel quel (version non finalisée, modèle actif)', async () => {
    mocks.templateRow = { id: TEMPLATE };
    mocks.rpcResult = { ok: false, code: 'version_not_finalized' };
    expect(await failureOf(contractTemplatesService.activate(AGENCY, ACTOR, TEMPLATE, VERSION))).toMatchObject({ status: 409, code: 'version_not_finalized' });
    mocks.rpcResult = { ok: false, code: 'template_active' };
    expect(await failureOf(contractTemplatesService.archive(AGENCY, ACTOR, TEMPLATE))).toMatchObject({ status: 409, code: 'template_active' });
  });
});
