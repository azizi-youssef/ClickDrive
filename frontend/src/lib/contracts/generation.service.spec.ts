import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildDocx, paragraph } from '@/tests/fixtures/contract-documents';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  contract: null as Record<string, unknown> | null,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResults: {} as Record<string, (args: Record<string, unknown>) => Record<string, unknown>>,
  uploads: [] as Array<{ path: string; contentType: string; bytes: Uint8Array }>,
  removed: [] as string[],
  uploadError: false,
  signed: [] as Array<{ path: string; options: unknown }>,
  prepared: null as unknown,
}));

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    from: () => {
      const api: Record<string, unknown> = {
        select: () => api,
        eq: () => api,
        maybeSingle: async () => ({ data: mocks.contract, error: null }),
      };
      return api;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      const handler = mocks.rpcResults[name];
      return { data: handler ? handler(args) : { ok: true }, error: null };
    },
    storage: {
      from: () => ({
        upload: async (path: string, body: Buffer, options: { contentType: string }) => {
          if (mocks.uploadError) return { error: { message: 'stockage hors service' } };
          mocks.uploads.push({ path, contentType: options.contentType, bytes: new Uint8Array(body) });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          mocks.removed.push(...paths);
          return { error: null };
        },
        createSignedUrl: async (path: string, _seconds: number, options?: unknown) => {
          mocks.signed.push({ path, options });
          return { data: { signedUrl: `https://stockage.invalid/${path}` }, error: null };
        },
      }),
    },
  }),
}));

vi.mock('./configuration.service', () => ({ prepareResolution: vi.fn(async () => mocks.prepared) }));

import { ContractServiceError } from './service-shared';
import { generationService, SNAPSHOT_REDACTED } from './generation.service';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const BOOKING = '44444444-4444-4444-8444-444444444444';
const GENERATED_PREFIX = `generated/${AGENCY}/${BOOKING}/${CONTRACT}/`;

const pdfBytes = async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  return pdf.save();
};

const overlay = {
  fieldKey: 'nom',
  sourcePath: 'customer.full_name',
  mappingType: 'OVERLAY',
  required: true,
  target: { page: 1, x: 72, y: 100, width: 200, height: 16 },
};

async function prepared(overrides: Row = {}, values: Record<string, string> = { nom: 'Karim Benali' }) {
  return {
    version: {},
    fileFormat: 'PDF_OVERLAY',
    locale: 'fr',
    vehicleTypeMatches: true,
    mappings: [overlay],
    resolved: { values, missing: [], missingRequired: [] },
    renderValues: values,
    clauses: [],
    sections: {},
    originalBytes: await pdfBytes(),
    ...overrides,
  };
}

function contract(status: string, extra: Row = {}) {
  mocks.contract = {
    id: CONTRACT,
    agency_id: AGENCY,
    booking_id: BOOKING,
    template_id: 'tpl',
    template_version_id: 'ver',
    contract_reference: 'CTR-20290101-ABC123',
    status,
    generation_count: 0,
    generated_file_path: null,
    missing_fields: [],
    ...extra,
  };
}

/** Les transitions vers GENERATING incrémentent le compteur comme la base */
function realisticTransitions() {
  mocks.rpcResults.contract_begin_generation = () => {
    if (mocks.contract) mocks.contract.generation_count = Number(mocks.contract.generation_count) + 1;
    return { ok: true, generation: Number(mocks.contract?.generation_count) };
  };
}

/** Changements d'état, vus de la même façon quelle que soit la fonction SQL (les fins et abandons de génération passent par les fonctions à jeton) */
const transitions = () =>
  mocks.rpcCalls.flatMap((call): Array<Record<string, unknown>> => {
    if (call.name === 'contract_transition') return [call.args];
    if (call.name === 'contract_begin_generation') return [{ ...call.args, p_to_status: 'GENERATING', p_expected_status: 'READY_FOR_GENERATION' }];
    if (call.name === 'contract_complete_generation') return [{ ...call.args, p_to_status: 'GENERATED', p_expected_status: 'GENERATING' }];
    if (call.name === 'contract_abort_generation') return [{ ...call.args, p_to_status: 'READY_FOR_GENERATION', p_expected_status: 'GENERATING', p_actor_id: null }];
    return [];
  });
const toStatuses = () => transitions().map((args) => args.p_to_status);

async function failureOf(promise: Promise<unknown>): Promise<ContractServiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ContractServiceError) return error;
    throw error;
  }
  throw new Error('Une erreur était attendue');
}

beforeEach(async () => {
  mocks.contract = null;
  mocks.rpcCalls = [];
  mocks.rpcResults = {};
  mocks.uploads = [];
  mocks.removed = [];
  mocks.uploadError = false;
  mocks.signed = [];
  mocks.prepared = await prepared();
  realisticTransitions();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('generationService.generate', () => {
  it('génération complète : instantané, rendu, dépôt sous un chemin propre à la génération, empreinte, état GENERATED', async () => {
    contract('READY_FOR_GENERATION');
    const result = await generationService.generate(AGENCY, ACTOR, CONTRACT);

    expect(toStatuses()).toEqual(['GENERATING', 'GENERATED']);
    expect(mocks.uploads).toHaveLength(1);
    expect(mocks.uploads[0].path).toBe(`${GENERATED_PREFIX}contract-1.pdf`);
    expect(mocks.uploads[0].contentType).toBe('application/pdf');

    const [starting, done] = transitions();
    expect(starting).toMatchObject({ p_actor_id: ACTOR, p_expected_status: 'READY_FOR_GENERATION' });
    expect(starting.p_snapshot).toMatchObject({ schemaVersion: 2, locale: 'fr', values: { nom: SNAPSHOT_REDACTED } });
    expect(done).toMatchObject({ p_expected_status: 'GENERATING', p_file_path: mocks.uploads[0].path, p_file_size: mocks.uploads[0].bytes.length });
    expect(done.p_file_sha256).toBe(createHash('sha256').update(mocks.uploads[0].bytes).digest('hex'));

    expect(result).toMatchObject({ status: 'GENERATED', alreadyGenerated: false, generation: 1, file: { kind: 'PDF', pageCount: 1 } });
    expect(mocks.removed).toEqual([]);
  });

  it('rejeu : un contrat déjà généré n’est pas regénéré (aucun rendu, aucun dépôt, aucune transition)', async () => {
    for (const status of ['GENERATED', 'UNDER_REVIEW', 'READY_FOR_SIGNATURE']) {
      contract(status, { generation_count: 1 });
      const result = await generationService.generate(AGENCY, ACTOR, CONTRACT);
      expect(result).toMatchObject({ alreadyGenerated: true, status, generation: 1 });
    }
    expect(mocks.rpcCalls).toEqual([]);
    expect(mocks.uploads).toEqual([]);
  });

  it('régénération explicite avant signature : nouveau fichier (compteur suivant), l’ancien n’est jamais écrasé', async () => {
    contract('GENERATED', { generation_count: 1, generated_file_path: `${GENERATED_PREFIX}contract-1.pdf` });
    const result = await generationService.generate(AGENCY, ACTOR, CONTRACT, { regenerate: true });
    expect(toStatuses()).toEqual(['READY_FOR_GENERATION', 'GENERATING', 'GENERATED']);
    expect(mocks.uploads[0].path).toBe(`${GENERATED_PREFIX}contract-2.pdf`);
    expect(result.generation).toBe(2);
    expect(mocks.removed).toEqual([]);
  });

  it('contrat signé, archivé ou annulé : jamais regénéré, même avec la demande explicite', async () => {
    for (const status of ['SIGNED', 'ARCHIVED', 'VOIDED']) {
      contract(status, { generation_count: 1 });
      expect(await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT, { regenerate: true }))).toMatchObject({ status: 409, code: 'contract_final' });
    }
    expect(mocks.rpcCalls).toEqual([]);
    expect(mocks.uploads).toEqual([]);
  });

  it('contrat d’une autre agence ou inconnu : introuvable', async () => {
    mocks.contract = null;
    expect(await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT))).toMatchObject({ status: 404 });
  });

  it('champ obligatoire manquant : rien n’est généré, le contrat attend les informations, le message liste les champs', async () => {
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({
      resolved: { values: { nom: '' }, missing: [], missingRequired: [{ fieldKey: 'customer.cin', label: 'N° de CIN' }] },
    });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 409, code: 'missing_required_fields', details: { missing: [{ fieldKey: 'customer.cin', label: 'N° de CIN' }] } });
    expect(transitions()).toEqual([expect.objectContaining({ p_to_status: 'PENDING_CUSTOMER_INFO', p_missing_fields: ['customer.cin'] })]);
    expect(mocks.uploads).toEqual([]);

    mocks.rpcCalls = [];
    contract('PENDING_CUSTOMER_INFO');
    await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(mocks.rpcCalls.map((call) => call.name)).toEqual(['contract_set_missing_fields']);
  });

  it('informations complétées : passage à « prêt » puis génération', async () => {
    contract('PENDING_CUSTOMER_INFO');
    await generationService.generate(AGENCY, ACTOR, CONTRACT);
    expect(toStatuses()).toEqual(['READY_FOR_GENERATION', 'GENERATING', 'GENERATED']);
  });

  it('modèle d’un autre type de véhicule : refusé avant toute génération', async () => {
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({ vehicleTypeMatches: false });
    expect(await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT))).toMatchObject({ status: 409, code: 'TEMPLATE_VEHICLE_MISMATCH' });
    expect(transitions()).toEqual([]);
  });

  it('problème de remplissage (texte arabe dans un PDF) : retour à « prêt » avec un code court, aucun dépôt, détails sans donnée personnelle', async () => {
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({}, { nom: 'محمد العلوي' });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 422, code: 'FILL_ISSUES' });
    expect(JSON.stringify(error.details)).not.toContain('محمد');
    expect(mocks.uploads).toEqual([]);
    expect(toStatuses()).toEqual(['GENERATING', 'READY_FOR_GENERATION']);
    expect(transitions()[1]).toMatchObject({ p_actor_id: null, p_expected_status: 'GENERATING', p_error_code: 'FILL_ISSUES' });
  });

  it('stockage indisponible : retour à « prêt », 503, aucun fichier orphelin', async () => {
    contract('READY_FOR_GENERATION');
    mocks.uploadError = true;
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 503, code: 'STORAGE_UNAVAILABLE' });
    expect(error.message).not.toMatch(/hors service/);
    expect(toStatuses()).toEqual(['GENERATING', 'READY_FOR_GENERATION']);
  });

  it('changement d’état refusé après le dépôt : le fichier déposé est supprimé et l’erreur d’origine est renvoyée', async () => {
    contract('READY_FOR_GENERATION');
    mocks.rpcResults.contract_begin_generation = () => ({ ok: true, generation: 1 });
    mocks.rpcResults.contract_complete_generation = () => ({ ok: false, code: 'transition_conflict' });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 409, code: 'transition_conflict' });
    expect(mocks.removed).toEqual([mocks.uploads[0].path]);
    expect(toStatuses()).toEqual(['GENERATING', 'GENERATED', 'READY_FOR_GENERATION']);
  });

  it('deux générations simultanées : la seconde est refusée par la garde de statut, rien n’est déposé', async () => {
    contract('READY_FOR_GENERATION');
    mocks.rpcResults.contract_begin_generation = () => ({ ok: false, code: 'transition_conflict' });
    expect(await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT))).toMatchObject({ status: 409, code: 'transition_conflict' });
    expect(mocks.uploads).toEqual([]);
    expect(toStatuses()).toEqual(['GENERATING']);
  });

  it('génération bloquée : reprise après le délai ; génération récente : 409 sans rendu', async () => {
    contract('GENERATING', { generation_count: 1 });
    mocks.rpcResults.contract_reset_stale_generation = () => ({ ok: false, code: 'generation_in_progress' });
    expect(await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT))).toMatchObject({ status: 409, code: 'generation_in_progress' });
    expect(mocks.uploads).toEqual([]);

    mocks.rpcCalls = [];
    mocks.rpcResults.contract_reset_stale_generation = () => ({ ok: true });
    await generationService.generate(AGENCY, ACTOR, CONTRACT);
    expect(mocks.rpcCalls.map((call) => call.name)).toEqual(['contract_reset_stale_generation', 'contract_begin_generation', 'contract_complete_generation']);
    expect(mocks.uploads[0].path).toBe(`${GENERATED_PREFIX}contract-2.pdf`);
  });

  it('modèle Word sans service de conversion : refusé par défaut AVANT tout verrouillage (aucun état modifié, aucun dépôt)', async () => {
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({ fileFormat: 'DOCX', mappings: [], originalBytes: buildDocx(paragraph('Locataire {{nom}}')) });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 409, code: 'RENDERER_NOT_CONFIGURED' });
    expect(mocks.uploads).toEqual([]);
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('modèle Word sans service de conversion, autorisation explicite : le DOCX rempli est enregistré comme tel (jamais présenté comme un PDF)', async () => {
    vi.stubEnv('CONTRACT_ALLOW_DOCX_OUTPUT', 'true');
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({ fileFormat: 'DOCX', mappings: [], originalBytes: buildDocx(paragraph('Locataire {{nom}}')) });
    const result = await generationService.generate(AGENCY, ACTOR, CONTRACT);
    expect(mocks.uploads[0].path).toBe(`${GENERATED_PREFIX}contract-1.docx`);
    expect(mocks.uploads[0].contentType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(result.file).toMatchObject({ kind: 'DOCX', pageCount: null });
  });

  it('modèle Word avec service de conversion en panne : 503, retour à « prêt » avec le code du service, rien de déposé', async () => {
    contract('READY_FOR_GENERATION');
    vi.stubEnv('CONTRACT_PDF_RENDERER_URL', 'https://renderer.example.test');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    mocks.prepared = await prepared({ fileFormat: 'DOCX', mappings: [], originalBytes: buildDocx(paragraph('Locataire {{nom}}')) });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 503, code: 'RENDERER_UNAVAILABLE' });
    expect(mocks.uploads).toEqual([]);
    expect(transitions()[1]).toMatchObject({ p_to_status: 'READY_FOR_GENERATION', p_error_code: 'RENDERER_UNAVAILABLE' });
  });

  it('modèle Word mal formé : 422, retour à « prêt », message sans contenu du document', async () => {
    vi.stubEnv('CONTRACT_ALLOW_DOCX_OUTPUT', 'true');
    contract('READY_FOR_GENERATION');
    mocks.prepared = await prepared({ fileFormat: 'DOCX', mappings: [], originalBytes: buildDocx(paragraph('Contrat secret {{nom')) });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 422, code: 'DOCX_TEMPLATE_INVALID' });
    expect(error.message).not.toMatch(/secret/);
  });

  it('l’instantané ne contient que les valeurs du document (pas de donnée du client en plus)', async () => {
    contract('READY_FOR_GENERATION');
    await generationService.generate(AGENCY, ACTOR, CONTRACT);
    const snapshot = JSON.stringify(transitions()[0].p_snapshot);
    expect(snapshot).toContain(SNAPSHOT_REDACTED);
    expect(snapshot).not.toContain('Karim Benali');
    expect(snapshot).not.toMatch(/birth|cin|passport|email|phone/i);
  });
});

describe('generationService.evaluate', () => {
  it('champs manquants : enregistrés sur un contrat en attente ; un contrat « prêt » repasse en attente', async () => {
    mocks.prepared = await prepared({ resolved: { values: {}, missing: [], missingRequired: [{ fieldKey: 'customer.cin', label: 'N° de CIN' }] } });
    contract('PENDING_CUSTOMER_INFO');
    expect(await generationService.evaluate(AGENCY, ACTOR, CONTRACT)).toEqual({
      status: 'PENDING_CUSTOMER_INFO',
      ready: false,
      missing: [{ fieldKey: 'customer.cin', label: 'N° de CIN' }],
      vehicleTypeMatches: true,
    });
    expect(mocks.rpcCalls[0]).toMatchObject({ name: 'contract_set_missing_fields', args: { p_fields: ['customer.cin'] } });

    mocks.rpcCalls = [];
    contract('READY_FOR_GENERATION');
    await generationService.evaluate(AGENCY, ACTOR, CONTRACT);
    expect(transitions()[0]).toMatchObject({ p_to_status: 'PENDING_CUSTOMER_INFO', p_missing_fields: ['customer.cin'] });
  });

  it('données complètes : le contrat devient prêt pour la génération', async () => {
    contract('PENDING_CUSTOMER_INFO');
    expect(await generationService.evaluate(AGENCY, ACTOR, CONTRACT)).toMatchObject({ status: 'READY_FOR_GENERATION', ready: true, missing: [] });
    expect(transitions()[0]).toMatchObject({ p_to_status: 'READY_FOR_GENERATION', p_missing_fields: [] });
  });

  it('contrat déjà généré : rien n’est recalculé', async () => {
    contract('GENERATED');
    expect(await generationService.evaluate(AGENCY, ACTOR, CONTRACT)).toMatchObject({ status: 'GENERATED', ready: false });
    expect(mocks.rpcCalls).toEqual([]);
  });
});

describe('generationService.fileUrl et advance', () => {
  it('aperçu en ligne (PDF) ou téléchargement ; un fichier Word est toujours téléchargé ; lien de 60 s sur le chemin lu en base', async () => {
    contract('GENERATED', { generated_file_path: `${GENERATED_PREFIX}contract-1.pdf` });
    const inline = await generationService.fileUrl(AGENCY, CONTRACT, 'inline');
    expect(inline).toMatchObject({ expiresInSeconds: 60, kind: 'PDF', fileName: 'contrat-CTR-20290101-ABC123.pdf' });
    expect(mocks.signed[0]).toEqual({ path: `${GENERATED_PREFIX}contract-1.pdf`, options: undefined });

    await generationService.fileUrl(AGENCY, CONTRACT, 'attachment');
    expect(mocks.signed[1].options).toEqual({ download: 'contrat-CTR-20290101-ABC123.pdf' });

    contract('GENERATED', { generated_file_path: `${GENERATED_PREFIX}contract-1.docx` });
    expect(await generationService.fileUrl(AGENCY, CONTRACT, 'inline')).toMatchObject({ kind: 'DOCX' });
    expect(mocks.signed[2].options).toEqual({ download: 'contrat-CTR-20290101-ABC123.docx' });
  });

  it('contrat non généré ou d’une autre agence : aucun lien', async () => {
    contract('READY_FOR_GENERATION');
    expect(await failureOf(generationService.fileUrl(AGENCY, CONTRACT))).toMatchObject({ status: 404, code: 'not_generated' });
    mocks.contract = null;
    expect(await failureOf(generationService.fileUrl(AGENCY, CONTRACT))).toMatchObject({ status: 404, code: 'not_found' });
    expect(mocks.signed).toEqual([]);
  });

  it('relecture puis prêt pour la signature : une transition gardée par le statut lu', async () => {
    contract('GENERATED');
    expect(await generationService.advance(AGENCY, ACTOR, CONTRACT, 'review')).toEqual({ status: 'UNDER_REVIEW' });
    expect(transitions()[0]).toMatchObject({ p_to_status: 'UNDER_REVIEW', p_expected_status: 'GENERATED', p_actor_id: ACTOR });
    mocks.rpcResults.contract_transition = () => ({ ok: false, code: 'invalid_transition' });
    contract('PENDING_CUSTOMER_INFO');
    expect(await failureOf(generationService.advance(AGENCY, ACTOR, CONTRACT, 'ready_for_signature'))).toMatchObject({ status: 409, code: 'invalid_transition' });
  });
});


describe('generationService.fileUrl — chemin contrôlé', () => {
  it('un chemin enregistré hors du dossier de l’agence et du contrat n’émet jamais de lien', async () => {
    contract('GENERATED', { generated_file_path: `generated/${BOOKING}/${AGENCY}/${CONTRACT}/contract-1.pdf` });
    expect(await failureOf(generationService.fileUrl(AGENCY, CONTRACT))).toMatchObject({ status: 500, code: 'path_invalid' });
    contract('GENERATED', { generated_file_path: `generated/44444444-4444-4444-8444-000000000000/${BOOKING}/${CONTRACT}/contract-1.pdf` });
    expect(await failureOf(generationService.fileUrl(AGENCY, CONTRACT))).toMatchObject({ code: 'path_invalid' });
    expect(mocks.signed).toEqual([]);
  });
});

describe('generationService.generate — jeton de verrouillage et données personnelles', () => {
  it('la fin de génération porte le numéro de la génération, et le fichier déposé porte le même', async () => {
    contract('READY_FOR_GENERATION');
    await generationService.generate(AGENCY, ACTOR, CONTRACT);
    const done = mocks.rpcCalls.find((call) => call.name === 'contract_complete_generation');
    expect(done?.args).toMatchObject({ p_generation: 1, p_actor_id: ACTOR, p_file_path: `${GENERATED_PREFIX}contract-1.pdf` });
  });

  it('génération remplacée entre-temps (jeton périmé) : 409, son fichier est supprimé, l’abandon n’altère pas la génération courante', async () => {
    contract('READY_FOR_GENERATION');
    mocks.rpcResults.contract_complete_generation = () => ({ ok: false, code: 'stale_generation' });
    mocks.rpcResults.contract_abort_generation = () => ({ ok: false, code: 'stale_generation' });
    const error = await failureOf(generationService.generate(AGENCY, ACTOR, CONTRACT));
    expect(error).toMatchObject({ status: 409, code: 'stale_generation' });
    expect(mocks.removed).toEqual([mocks.uploads[0].path]);
    const abort = mocks.rpcCalls.find((call) => call.name === 'contract_abort_generation');
    expect(abort?.args).toMatchObject({ p_generation: 1 });
  });

  it('l’instantané ne garde aucune donnée personnelle du client : les champs sensibles sont masqués, les autres conservés', async () => {
    contract('READY_FOR_GENERATION');
    const values = { nom: 'Karim Benali', cin: 'AB123456', agence: 'Agence Nador', vide: '' };
    mocks.prepared = await prepared(
      {
        mappings: [
          overlay,
          { ...overlay, fieldKey: 'cin', sourcePath: 'customer.cin' },
          { ...overlay, fieldKey: 'agence', sourcePath: 'agency.name', required: false },
          { ...overlay, fieldKey: 'vide', sourcePath: 'customer.phone', required: false },
        ],
      },
      values
    );
    await generationService.generate(AGENCY, ACTOR, CONTRACT);
    const snapshot = transitions()[0].p_snapshot as { values: Record<string, string> };
    expect(snapshot.values).toEqual({ nom: SNAPSHOT_REDACTED, cin: SNAPSHOT_REDACTED, agence: 'Agence Nador', vide: '' });
    expect(JSON.stringify(snapshot)).not.toMatch(/Karim|AB123456/);
  });
});
