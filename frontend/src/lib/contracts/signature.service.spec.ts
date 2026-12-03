import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDocx, paragraph } from '@/tests/fixtures/contract-documents';

const AGENCY_A = '11111111-1111-4111-8111-111111111111';
const AGENCY_B = '22222222-2222-4222-8222-222222222222';
const BOOKING = '44444444-4444-4444-8444-444444444444';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const ACTOR = '55555555-5555-4555-8555-555555555555';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  contracts: [] as Row[],
  uploads: [] as string[],
  removed: [] as string[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResult: { ok: true } as Record<string, unknown>,
  uploadError: null as null | { message: string },
  existingOnce: false,
  downloadSize: 100,
}));

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    from: () => {
      const filters: Array<[string, unknown]> = [];
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          return chain;
        },
        maybeSingle: async () => ({ data: state.contracts.find((row) => filters.every(([column, value]) => row[column] === value)) ?? null, error: null }),
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args });
      return { data: state.rpcResult, error: null };
    },
    storage: {
      from: () => ({
        upload: async (path: string) => {
          if (state.existingOnce) {
            state.existingOnce = false;
            return { error: { message: 'The resource already exists' } };
          }
          if (state.uploadError) return { error: state.uploadError };
          state.uploads.push(path);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          state.removed.push(...paths);
          return { error: null };
        },
        download: async () => ({ data: { size: state.downloadSize, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }, error: null }),
      }),
    },
  }),
}));

import { ContractServiceError } from './service-shared';
import { signatureService } from './signature.service';

const contract = (overrides: Row = {}): Row => ({
  id: CONTRACT,
  agency_id: AGENCY_A,
  booking_id: BOOKING,
  contract_reference: 'CTR-20281201-0001',
  status: 'READY_FOR_SIGNATURE',
  generated_file_path: `generated/${AGENCY_A}/${BOOKING}/${CONTRACT}/contract-1.pdf`,
  signed_file_path: null,
  ...overrides,
});

async function pdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return doc.save();
}

const failure = async (promise: Promise<unknown>): Promise<ContractServiceError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ContractServiceError) return error;
    throw error;
  }
  throw new Error('Aucune erreur levée');
};

beforeEach(() => {
  state.contracts = [contract()];
  state.uploads = [];
  state.removed = [];
  state.rpcCalls = [];
  state.rpcResult = { ok: true };
  state.uploadError = null;
  state.existingOnce = false;
  state.downloadSize = 100;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('signatureService.confirmSigned', () => {
  const input = async (overrides: Record<string, unknown> = {}) => ({
    agencyId: AGENCY_A,
    actorId: ACTOR,
    contractId: CONTRACT,
    confirmed: true,
    file: { bytes: await pdf(), fileName: 'signe.pdf', declaredMime: 'application/pdf' },
    ...overrides,
  });

  it('signature physique confirmée : PDF déposé sous le dossier du contrat puis transition SIGNED avec empreinte', async () => {
    const result = await signatureService.confirmSigned(await input());
    expect(result.status).toBe('SIGNED');
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    const path = `signed/${AGENCY_A}/${BOOKING}/${CONTRACT}/signed-contract.pdf`;
    expect(state.uploads).toEqual([path]);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0].args).toMatchObject({ p_contract_id: CONTRACT, p_to_status: 'SIGNED', p_actor_id: ACTOR, p_expected_status: 'READY_FOR_SIGNATURE', p_file_path: path });
    expect(state.removed).toEqual([]);
  });

  it('agence étrangère : « introuvable », ni dépôt ni transition', async () => {
    const error = await failure(signatureService.confirmSigned(await input({ agencyId: AGENCY_B })));
    expect(error).toMatchObject({ status: 404, code: 'not_found' });
    expect(state.uploads).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it('sans confirmation explicite : refusé avant tout dépôt', async () => {
    const error = await failure(signatureService.confirmSigned(await input({ confirmed: false })));
    expect(error).toMatchObject({ status: 422, code: 'confirmation_required' });
    expect(state.uploads).toEqual([]);
  });

  it('déjà signé ou archivé : jamais remplacé (409), le fichier existant n’est pas touché', async () => {
    for (const status of ['SIGNED', 'ARCHIVED']) {
      state.contracts = [contract({ status, signed_file_path: `signed/${AGENCY_A}/${BOOKING}/${CONTRACT}/signed-contract.pdf` })];
      const error = await failure(signatureService.confirmSigned(await input()));
      expect(error).toMatchObject({ status: 409, code: 'already_signed' });
    }
    expect(state.uploads).toEqual([]);
    expect(state.removed).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it('pas encore prêt pour la signature (généré, en relecture, annulé…) : refusé', async () => {
    for (const status of ['PENDING_CUSTOMER_INFO', 'GENERATED', 'UNDER_REVIEW', 'VOIDED']) {
      state.contracts = [contract({ status })];
      expect(await failure(signatureService.confirmSigned(await input()))).toMatchObject({ status: 409, code: 'not_ready_for_signature' });
    }
    expect(state.uploads).toEqual([]);
  });

  it('fichiers refusés : Word, texte déguisé en PDF, vide', async () => {
    const docx = buildDocx(paragraph('Contrat'));
    const asDocx = await failure(signatureService.confirmSigned(await input({ file: { bytes: docx, fileName: 'signe.docx', declaredMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } })));
    expect(asDocx).toMatchObject({ status: 422, code: 'SIGNED_MUST_BE_PDF' });
    const fake = await failure(signatureService.confirmSigned(await input({ file: { bytes: new TextEncoder().encode('pas un pdf'), fileName: 'signe.pdf', declaredMime: 'application/pdf' } })));
    expect(fake.status).toBe(422);
    const empty = await failure(signatureService.confirmSigned(await input({ file: { bytes: new Uint8Array(), fileName: 'signe.pdf', declaredMime: 'application/pdf' } })));
    expect(empty.status).toBe(422);
    expect(state.uploads).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it('refus de la base après le dépôt (droit manquant, état périmé) : le fichier déposé est supprimé, aucune signature', async () => {
    state.rpcResult = { ok: false, code: 'forbidden' };
    const error = await failure(signatureService.confirmSigned(await input()));
    expect(error.status).toBeGreaterThanOrEqual(400);
    expect(state.removed).toEqual([`signed/${AGENCY_A}/${BOOKING}/${CONTRACT}/signed-contract.pdf`]);
  });

  it('stockage indisponible : 503 neutre, aucune transition', async () => {
    state.uploadError = { message: 'connect ECONNREFUSED 10.0.0.1 secret-detail' };
    const error = await failure(signatureService.confirmSigned(await input()));
    expect(error).toMatchObject({ status: 503, code: 'STORAGE_UNAVAILABLE' });
    expect(error.message).not.toMatch(/ECONN|secret|10\.0/);
    expect(state.rpcCalls).toEqual([]);
  });

  it('fichier orphelin d’une tentative interrompue : remplacé, jamais le fichier d’un contrat signé', async () => {
    state.existingOnce = true;
    await signatureService.confirmSigned(await input());
    expect(state.removed).toEqual([`signed/${AGENCY_A}/${BOOKING}/${CONTRACT}/signed-contract.pdf`]);
    expect(state.uploads).toHaveLength(1);
  });
});

describe('signatureService.lifecycle', () => {
  it('annulation : motif obligatoire, agence du contrat, état attendu transmis à la base', async () => {
    expect((await failure(signatureService.lifecycle({ agencyId: AGENCY_A, actorId: ACTOR, contractId: CONTRACT, action: 'void' }))).code).toBeTruthy();
    expect(state.rpcCalls).toEqual([]);
    expect(await signatureService.lifecycle({ agencyId: AGENCY_A, actorId: ACTOR, contractId: CONTRACT, action: 'void', reason: '  Mauvais modèle  ' })).toEqual({ status: 'VOIDED' });
    expect(state.rpcCalls[0].args).toMatchObject({ p_to_status: 'VOIDED', p_reason: 'Mauvais modèle', p_expected_status: 'READY_FOR_SIGNATURE', p_actor_id: ACTOR });
  });

  it('agence étrangère : introuvable, aucune écriture', async () => {
    expect(await failure(signatureService.lifecycle({ agencyId: AGENCY_B, actorId: ACTOR, contractId: CONTRACT, action: 'void', reason: 'Test test' }))).toMatchObject({ status: 404 });
    expect(await failure(signatureService.lifecycle({ agencyId: AGENCY_B, actorId: ACTOR, contractId: CONTRACT, action: 'archive' }))).toMatchObject({ status: 404 });
    expect(state.rpcCalls).toEqual([]);
  });

  it('archivage : seulement un contrat signé', async () => {
    expect(await failure(signatureService.lifecycle({ agencyId: AGENCY_A, actorId: ACTOR, contractId: CONTRACT, action: 'archive' }))).toMatchObject({ status: 409 });
    state.contracts = [contract({ status: 'SIGNED' })];
    expect(await signatureService.lifecycle({ agencyId: AGENCY_A, actorId: ACTOR, contractId: CONTRACT, action: 'archive' })).toEqual({ status: 'ARCHIVED' });
  });
});

describe('signatureService.document', () => {
  it('lit le document de l’agence du contrat, avec type et nom de fichier sûrs', async () => {
    const file = await signatureService.document(AGENCY_A, CONTRACT, 'generated');
    expect(file.contentType).toBe('application/pdf');
    expect(file.fileName).toBe('contrat-CTR-20281201-0001.pdf');
  });

  it('agence étrangère : introuvable ; contrat non généré ou non signé : 404 explicite', async () => {
    expect(await failure(signatureService.document(AGENCY_B, CONTRACT, 'generated'))).toMatchObject({ status: 404 });
    expect(await failure(signatureService.document(AGENCY_A, CONTRACT, 'signed'))).toMatchObject({ status: 404, code: 'not_signed' });
    state.contracts = [contract({ generated_file_path: null })];
    expect(await failure(signatureService.document(AGENCY_A, CONTRACT, 'generated'))).toMatchObject({ status: 404, code: 'not_generated' });
  });

  it('chemin enregistré hors du dossier de l’agence et du contrat : jamais lu', async () => {
    state.contracts = [contract({ generated_file_path: `generated/${AGENCY_B}/${BOOKING}/${CONTRACT}/contract-1.pdf` })];
    expect(await failure(signatureService.document(AGENCY_A, CONTRACT, 'generated'))).toMatchObject({ status: 500, code: 'path_invalid' });
    state.contracts = [contract({ signed_file_path: `generated/${AGENCY_A}/${BOOKING}/${CONTRACT}/contract-1.pdf` })];
    expect(await failure(signatureService.document(AGENCY_A, CONTRACT, 'signed'))).toMatchObject({ code: 'path_invalid' });
  });

  it('document trop volumineux : refusé', async () => {
    state.downloadSize = 30 * 1024 * 1024;
    expect(await failure(signatureService.document(AGENCY_A, CONTRACT, 'generated'))).toMatchObject({ status: 413 });
  });
});
