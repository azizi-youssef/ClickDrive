import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { ContractFileError, validateContractFile } from './file-validation';
import { CONTRACTS_BUCKET, ContractServiceError, dbFailure, failFromCode } from './service-shared';

/**
 * Signature physique, annulation, archivage et lecture des documents d'un contrat.
 *
 * La signature est PHYSIQUE (remise du véhicule) : le contrat n'est « signé » que lorsqu'un membre habilité (contracts.sign) dépose
 * le document signé ET confirme explicitement qu'il l'a vérifié. Générer, télécharger ou imprimer ne signe rien. Le document signé
 * est un PDF contrôlé (jamais exécutable, jamais chiffré), déposé sous un chemin unique : il n'est ni écrasé ni remplacé ;
 * une correction passe par l'annulation motivée du contrat puis un nouveau contrat.
 */

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

type ContractRow = {
  id: string;
  agency_id: string;
  booking_id: string;
  contract_reference: string;
  status: string;
  generated_file_path: string | null;
  signed_file_path: string | null;
};

const COLUMNS = 'id, agency_id, booking_id, contract_reference, status, generated_file_path, signed_file_path';

async function loadContract(agencyId: string, contractId: string): Promise<ContractRow> {
  const supabase = await requireServiceRoleClient('contracts.signature.lookup');
  const { data, error } = await supabase.from('contracts').select(COLUMNS).eq('id', contractId).eq('agency_id', agencyId).maybeSingle();
  if (error) throw dbFailure('lecture du contrat', error);
  if (!data) throw new ContractServiceError(404, 'not_found', 'Contrat introuvable.');
  return data as unknown as ContractRow;
}

async function transition(args: { contractId: string; to: string; actorId: string; expected: string; filePath?: string; sha256?: string; size?: number; reason?: string }) {
  const supabase = await requireServiceRoleClient('contracts.signature.transition');
  const { data, error } = await supabase.rpc('contract_transition', {
    p_contract_id: args.contractId,
    p_to_status: args.to,
    p_actor_id: args.actorId,
    p_expected_status: args.expected,
    p_file_path: args.filePath ?? null,
    p_file_sha256: args.sha256 ?? null,
    p_file_size: args.size ?? null,
    p_reason: args.reason ?? null,
    p_error_code: null,
    p_snapshot: null,
    p_missing_fields: null,
    p_metadata: {},
  });
  if (error) throw dbFailure('changement d’état du contrat', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string };
  if (!result.ok) failFromCode(result.code);
}

async function removeObject(path: string): Promise<void> {
  try {
    const supabase = await requireServiceRoleClient('contracts.signature.cleanup');
    await supabase.storage.from(CONTRACTS_BUCKET).remove([path]);
  } catch (error) {
    console.error('[Contracts] Nettoyage du document signé impossible :', error instanceof Error ? error.message : error);
  }
}

export const signatureService = {
  /**
   * Confirme la signature physique : dépose le PDF signé puis passe le contrat à SIGNED (une transaction SQL : fichier, empreinte,
   * événement, audit). Exige `confirmed` : la case « je confirme » du formulaire, jamais présumée.
   */
  async confirmSigned(input: {
    agencyId: string;
    actorId: string;
    contractId: string;
    confirmed: boolean;
    file: { bytes: Uint8Array; fileName: string; declaredMime: string };
  }): Promise<{ status: 'SIGNED'; sha256: string; pageCount: number | null }> {
    const contract = await loadContract(input.agencyId, input.contractId);
    if (contract.status === 'SIGNED' || contract.status === 'ARCHIVED') {
      throw new ContractServiceError(409, 'already_signed', 'Ce contrat est déjà signé : le document signé ne peut pas être remplacé.');
    }
    if (contract.status !== 'READY_FOR_SIGNATURE') {
      throw new ContractServiceError(409, 'not_ready_for_signature', 'Le contrat doit être généré, relu et marqué « prêt pour la signature » avant le dépôt du document signé.');
    }
    if (!input.confirmed) {
      throw new ContractServiceError(422, 'confirmation_required', 'Confirmez que le document déposé est bien le contrat signé par le locataire.');
    }

    let validated;
    try {
      validated = await validateContractFile({ bytes: input.file.bytes, fileName: input.file.fileName, declaredMime: input.file.declaredMime });
    } catch (error) {
      if (error instanceof ContractFileError) throw new ContractServiceError(422, error.code, error.message);
      throw error;
    }
    if (validated.format === 'DOCX') {
      throw new ContractServiceError(422, 'SIGNED_MUST_BE_PDF', 'Le document signé doit être un PDF (scannez le contrat signé).');
    }

    const path = `signed/${input.agencyId}/${contract.booking_id}/${contract.id}/signed-contract.pdf`;
    const supabase = await requireServiceRoleClient('contracts.signature.upload');
    const upload = () =>
      supabase.storage.from(CONTRACTS_BUCKET).upload(path, Buffer.from(input.file.bytes), { contentType: 'application/pdf', upsert: false });
    let { error: uploadError } = await upload();
    if (uploadError && /exist|duplicate/i.test(uploadError.message)) {
      // Fichier orphelin d'une tentative interrompue (le contrat n'est pas signé en base) : sans risque de le remplacer
      await removeObject(path);
      ({ error: uploadError } = await upload());
    }
    if (uploadError) {
      console.error('[Contracts] Dépôt du document signé impossible :', uploadError.message);
      throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le document signé n’a pas pu être enregistré. Réessayez dans un instant.');
    }

    try {
      await transition({ contractId: contract.id, to: 'SIGNED', actorId: input.actorId, expected: 'READY_FOR_SIGNATURE', filePath: path, sha256: validated.sha256, size: validated.size });
    } catch (error) {
      await removeObject(path);
      throw error;
    }
    return { status: 'SIGNED', sha256: validated.sha256, pageCount: validated.pageCount };
  },

  /** Annulation motivée (contracts.archive) ou archivage d'un contrat signé ; l'historique et les fichiers sont conservés */
  async lifecycle(input: { agencyId: string; actorId: string; contractId: string; action: 'void' | 'archive'; reason?: string }): Promise<{ status: string }> {
    const contract = await loadContract(input.agencyId, input.contractId);
    if (input.action === 'archive') {
      if (contract.status !== 'SIGNED') throw new ContractServiceError(409, 'invalid_transition', 'Seul un contrat signé peut être archivé.');
      await transition({ contractId: contract.id, to: 'ARCHIVED', actorId: input.actorId, expected: contract.status });
      return { status: 'ARCHIVED' };
    }
    if (!input.reason || input.reason.trim().length < 3) failFromCode('reason_required');
    await transition({ contractId: contract.id, to: 'VOIDED', actorId: input.actorId, expected: contract.status, reason: input.reason!.trim() });
    return { status: 'VOIDED' };
  },

  /** Octets du document (généré ou signé) pour l'affichage ou l'impression dans l'espace agence : contrôlé à chaque lecture, jamais mis en cache */
  async document(agencyId: string, contractId: string, kind: 'generated' | 'signed') {
    const contract = await loadContract(agencyId, contractId);
    const path = kind === 'signed' ? contract.signed_file_path : contract.generated_file_path;
    if (!path) throw new ContractServiceError(404, kind === 'signed' ? 'not_signed' : 'not_generated', kind === 'signed' ? 'Aucun document signé pour ce contrat.' : 'Ce contrat n’a pas encore été généré.');
    // Le chemin vient de la base et doit rester dans le dossier de l'agence et du contrat
    if (!path.startsWith(`${kind === 'signed' ? 'signed' : 'generated'}/${agencyId}/${contract.booking_id}/${contract.id}/`)) {
      throw new ContractServiceError(500, 'path_invalid', 'Le document est indisponible.');
    }
    const supabase = await requireServiceRoleClient('contracts.document.read');
    const { data, error } = await supabase.storage.from(CONTRACTS_BUCKET).download(path);
    if (error || !data) {
      console.error('[Contracts] Lecture du document impossible :', error?.message);
      throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le document n’est pas disponible pour le moment.');
    }
    if (data.size > MAX_DOCUMENT_BYTES) throw new ContractServiceError(413, 'document_too_large', 'Le document est trop volumineux pour être affiché.');
    const isDocx = path.endsWith('.docx');
    return {
      bytes: new Uint8Array(await data.arrayBuffer()),
      contentType: isDocx ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf',
      fileName: `${kind === 'signed' ? 'contrat-signe' : 'contrat'}-${contract.contract_reference}.${isDocx ? 'docx' : 'pdf'}`,
    };
  },
};
