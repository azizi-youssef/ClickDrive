import { logger } from '@/lib/observability/logger';
import { createHash } from 'node:crypto';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { RenderError } from './adapters/errors';
import { rendererConfigFromEnv } from './adapters/pdf-renderer';
import { prepareResolution, type PreparedResolution } from './configuration.service';
import { fieldDefinition } from './fields';
import { renderContractDocument } from './renderer';
import { CONTRACTS_BUCKET, ContractServiceError, dbFailure, failFromCode } from './service-shared';

/**
 * Génération des contrats : évaluation des données, génération idempotente, aperçu et téléchargement par lien temporaire.
 *
 * Chaîne de génération (chaque étape est reprise en cas d'échec, jamais de contrat à moitié écrit) :
 *   1. contrat et agence relus en base (l'agence de l'URL doit être celle du contrat) ;
 *   2. résolution des champs sur les sources de confiance (réservation, véhicule, agence, infos client) ;
 *   3. champ obligatoire manquant → le contrat reste en attente d'informations, rien n'est généré ;
 *   4. transition atomique READY_FOR_GENERATION → GENERATING avec l'INSTANTANÉ des données (une seule génération à la fois) ;
 *   5. rendu (DOCX / PDF) puis contrôle du document ; tout problème de remplissage bloque ;
 *   6. dépôt dans le bucket privé sous un chemin propre à cette génération (jamais d'écrasement) ;
 *   7. transition GENERATING → GENERATED avec chemin et empreinte SHA-256, événement et audit.
 * Un échec après l'étape 4 ramène le contrat à READY_FOR_GENERATION avec un code d'erreur court (aucun détail interne ni
 * donnée personnelle), supprime le fichier déposé s'il y en a un, et permet une nouvelle tentative sans doublon.
 */

const SIGNED_URL_SECONDS = 60;
const STALE_GENERATION_MINUTES = 10;

type ContractRow = {
  id: string;
  agency_id: string;
  booking_id: string;
  template_id: string;
  template_version_id: string;
  contract_reference: string;
  status: string;
  generation_count: number;
  generated_file_path: string | null;
  missing_fields: string[];
};

const CONTRACT_COLUMNS =
  'id, agency_id, booking_id, template_id, template_version_id, contract_reference, status, generation_count, generated_file_path, missing_fields';

export type MissingFieldInfo = { fieldKey: string; label: string; sourcePath?: string };

export type EvaluationResult = { status: string; ready: boolean; missing: MissingFieldInfo[]; vehicleTypeMatches: boolean };

export type GenerationResult = {
  contractId: string;
  reference: string;
  status: string;
  /** Vrai : le contrat était déjà généré, rien n'a été regénéré */
  alreadyGenerated: boolean;
  generation: number;
  file: { kind: 'PDF' | 'DOCX'; sha256: string; size: number; pageCount: number | null } | null;
};

const FAILURE_STATUS: Record<string, number> = {
  FILL_ISSUES: 422,
  DOCX_TEMPLATE_INVALID: 422,
  PDF_TEMPLATE_INVALID: 422,
  RENDERER_NOT_CONFIGURED: 409,
  RENDERER_UNAVAILABLE: 503,
  RENDERER_REJECTED: 422,
  STORAGE_UNAVAILABLE: 503,
};

async function loadContract(agencyId: string, contractId: string): Promise<ContractRow> {
  const supabase = await requireServiceRoleClient('contracts.generation.lookup');
  const { data, error } = await supabase.from('contracts').select(CONTRACT_COLUMNS).eq('id', contractId).eq('agency_id', agencyId).maybeSingle();
  if (error) throw dbFailure('lecture du contrat', error);
  if (!data) throw new ContractServiceError(404, 'not_found', 'Contrat introuvable.');
  return data as unknown as ContractRow;
}

type TransitionArgs = {
  contractId: string;
  to: string;
  actorId: string | null;
  expected: string;
  filePath?: string;
  fileSha256?: string;
  fileSize?: number;
  errorCode?: string;
  snapshot?: Record<string, unknown>;
  missingFields?: string[];
};

async function transition(args: TransitionArgs): Promise<void> {
  const supabase = await requireServiceRoleClient('contracts.generation.transition');
  const { data, error } = await supabase.rpc('contract_transition', {
    p_contract_id: args.contractId,
    p_to_status: args.to,
    p_actor_id: args.actorId,
    p_expected_status: args.expected,
    p_file_path: args.filePath ?? null,
    p_file_sha256: args.fileSha256 ?? null,
    p_file_size: args.fileSize ?? null,
    p_reason: null,
    p_error_code: args.errorCode ?? null,
    p_snapshot: args.snapshot ?? null,
    p_missing_fields: args.missingFields ?? null,
    p_metadata: {},
  });
  if (error) throw dbFailure('changement d’état du contrat', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string };
  if (!result.ok) failFromCode(result.code);
}

/**
 * Fin d'une génération avec JETON DE VERROUILLAGE : la base n'accepte que si le compteur de génération est encore celui de
 * cette exécution (une génération libérée après un délai, puis remplacée, ne peut plus rien écrire) et que le fichier porte son numéro.
 */
async function completeGeneration(args: { contractId: string; generation: number; actorId: string; path: string; sha256: string; size: number }): Promise<void> {
  const supabase = await requireServiceRoleClient('contracts.generation.complete');
  const { data, error } = await supabase.rpc('contract_complete_generation', {
    p_contract_id: args.contractId,
    p_generation: args.generation,
    p_actor_id: args.actorId,
    p_file_path: args.path,
    p_file_sha256: args.sha256,
    p_file_size: args.size,
  });
  if (error) throw dbFailure('enregistrement du contrat généré', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string };
  if (!result.ok) failFromCode(result.code);
}

/** Abandon d'une génération, sous le même jeton : sans effet si une génération plus récente a pris la place */
async function abortGeneration(contractId: string, generation: number, errorCode: string): Promise<void> {
  const supabase = await requireServiceRoleClient('contracts.generation.abort');
  const { data, error } = await supabase.rpc('contract_abort_generation', { p_contract_id: contractId, p_generation: generation, p_error_code: errorCode });
  if (error) throw dbFailure('retour à l’état prêt', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string };
  if (!result.ok && result.code !== 'stale_generation') failFromCode(result.code);
}

/** Variante autorisée explicitement (développement) : sans convertisseur, un modèle Word reste un document Word */
function docxOutputAllowed(): boolean {
  return process.env.CONTRACT_ALLOW_DOCX_OUTPUT?.trim().toLowerCase() === 'true';
}

function labelsOf(prepared: PreparedResolution): MissingFieldInfo[] {
  return prepared.resolved.missingRequired.map((field) => ({ fieldKey: field.fieldKey, label: field.label, sourcePath: field.sourcePath }));
}

/** Valeur personnelle remplacée dans l'instantané : le document généré (empreinte SHA-256) reste la seule pièce qui la contient */
export const SNAPSHOT_REDACTED = '[donnée personnelle non conservée]';

/**
 * Instantané « contractuel » : les valeurs du document, déjà formatées, SANS les données personnelles du client (identité, contact,
 * adresse, permis). Il prouve quels champs ont été remplis et avec quelles données de la location, pas qui est le client : la base
 * ne garde donc pas une seconde copie, en clair, de pièces d'identité (la colonne n'est de toute façon lisible que par le serveur).
 */
function buildSnapshot(prepared: PreparedResolution, contract: ContractRow): Record<string, unknown> {
  const sensitiveKeys = new Set(prepared.mappings.filter((mapping) => fieldDefinition(mapping.sourcePath)?.sensitive).map((mapping) => mapping.fieldKey));
  const values = Object.fromEntries(
    Object.entries(prepared.renderValues).map(([key, value]) => [
      key,
      value !== '' && (sensitiveKeys.has(key) || fieldDefinition(key)?.sensitive) ? SNAPSHOT_REDACTED : value,
    ])
  );
  return {
    schemaVersion: 2,
    contractReference: contract.contract_reference,
    locale: prepared.locale,
    fileFormat: prepared.fileFormat,
    values,
    clauses: prepared.clauses.map((clause) => ({ title: clause.title })),
    optionalMissing: prepared.resolved.missing.filter((field) => !field.required).map((field) => field.fieldKey),
  };
}

/** READY_FOR_GENERATION → GENERATING et lecture du jeton de verrouillage dans le même appel (atomique) */
async function beginGeneration(args: { contractId: string; actorId: string; snapshot: Record<string, unknown> }): Promise<number> {
  const supabase = await requireServiceRoleClient('contracts.generation.begin');
  const { data, error } = await supabase.rpc('contract_begin_generation', {
    p_contract_id: args.contractId,
    p_actor_id: args.actorId,
    p_snapshot: args.snapshot,
  });
  if (error) throw dbFailure('démarrage de la génération', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string; generation?: number };
  if (!result.ok) failFromCode(result.code);
  return Number(result.generation);
}

async function removeGenerated(path: string): Promise<void> {
  try {
    const supabase = await requireServiceRoleClient('contracts.generation.cleanup');
    await supabase.storage.from(CONTRACTS_BUCKET).remove([path]);
  } catch (error) {
    logger.error('contracts.nettoyage_du_fichier_genere_impossible', { error });
  }
}

export const generationService = {
  /**
   * Vérifie les données d'un contrat qui n'est pas encore généré : les champs obligatoires manquants sont enregistrés
   * (le contrat attend alors les informations), sinon il devient prêt pour la génération.
   */
  /** `actorId` null : réévaluation par le serveur après une saisie du client (seules les transitions « système » sont permises) */
  async evaluate(agencyId: string, actorId: string | null, contractId: string): Promise<EvaluationResult> {
    const contract = await loadContract(agencyId, contractId);
    if (contract.status !== 'PENDING_CUSTOMER_INFO' && contract.status !== 'READY_FOR_GENERATION') {
      return { status: contract.status, ready: false, missing: [], vehicleTypeMatches: true };
    }
    const prepared = await prepareResolution({ agencyId, versionId: contract.template_version_id, bookingId: contract.booking_id });
    const missing = labelsOf(prepared);
    const supabase = await requireServiceRoleClient('contracts.generation.evaluate');
    const keys = missing.map((field) => field.fieldKey);

    if (missing.length > 0 || !prepared.vehicleTypeMatches) {
      if (contract.status === 'PENDING_CUSTOMER_INFO') {
        const { data, error } = await supabase.rpc('contract_set_missing_fields', { p_contract_id: contractId, p_actor_id: actorId, p_fields: keys });
        if (error) throw dbFailure('enregistrement des champs manquants', error);
        const result = (data ?? {}) as { ok?: boolean; code?: string };
        if (!result.ok) failFromCode(result.code);
        return { status: 'PENDING_CUSTOMER_INFO', ready: false, missing, vehicleTypeMatches: prepared.vehicleTypeMatches };
      }
      await transition({ contractId, to: 'PENDING_CUSTOMER_INFO', actorId, expected: 'READY_FOR_GENERATION', missingFields: keys });
      return { status: 'PENDING_CUSTOMER_INFO', ready: false, missing, vehicleTypeMatches: prepared.vehicleTypeMatches };
    }

    if (contract.status === 'PENDING_CUSTOMER_INFO') {
      await transition({ contractId, to: 'READY_FOR_GENERATION', actorId, expected: 'PENDING_CUSTOMER_INFO', missingFields: [] });
    }
    return { status: 'READY_FOR_GENERATION', ready: true, missing: [], vehicleTypeMatches: true };
  },

  async generate(agencyId: string, actorId: string, contractId: string, options: { regenerate?: boolean } = {}): Promise<GenerationResult> {
    let contract = await loadContract(agencyId, contractId);

    // Rejeu : un contrat déjà généré n'est jamais regénéré sans demande explicite (et jamais une fois signé)
    if (['GENERATED', 'UNDER_REVIEW', 'READY_FOR_SIGNATURE'].includes(contract.status)) {
      if (!options.regenerate) {
        return {
          contractId,
          reference: contract.contract_reference,
          status: contract.status,
          alreadyGenerated: true,
          generation: contract.generation_count,
          file: null,
        };
      }
      await transition({ contractId, to: 'READY_FOR_GENERATION', actorId, expected: contract.status });
      contract = { ...contract, status: 'READY_FOR_GENERATION' };
    }
    if (['SIGNED', 'ARCHIVED', 'VOIDED'].includes(contract.status)) {
      throw new ContractServiceError(409, 'contract_final', 'Ce contrat est signé, archivé ou annulé : il ne peut plus être régénéré. Annulez-le et créez-en un nouveau si une correction est nécessaire.');
    }

    // Génération restée bloquée (processus interrompu) : reprise après un délai, jamais pendant une génération récente
    if (contract.status === 'GENERATING') {
      const supabase = await requireServiceRoleClient('contracts.generation.reset');
      const { data, error } = await supabase.rpc('contract_reset_stale_generation', { p_contract_id: contractId, p_stale_minutes: STALE_GENERATION_MINUTES });
      if (error) throw dbFailure('reprise de la génération', error);
      const result = (data ?? {}) as { ok?: boolean; code?: string };
      if (!result.ok) failFromCode(result.code);
      contract = { ...contract, status: 'READY_FOR_GENERATION' };
    }

    const prepared = await prepareResolution({ agencyId, versionId: contract.template_version_id, bookingId: contract.booking_id, withOriginal: true });
    const missing = labelsOf(prepared);
    if (!prepared.vehicleTypeMatches) {
      throw new ContractServiceError(409, 'TEMPLATE_VEHICLE_MISMATCH', 'Le modèle de ce contrat ne correspond pas au type du véhicule réservé.');
    }
    if (missing.length > 0) {
      const keys = missing.map((field) => field.fieldKey);
      if (contract.status === 'READY_FOR_GENERATION') {
        await transition({ contractId, to: 'PENDING_CUSTOMER_INFO', actorId, expected: 'READY_FOR_GENERATION', missingFields: keys });
      } else {
        const supabase = await requireServiceRoleClient('contracts.generation.missing');
        await supabase.rpc('contract_set_missing_fields', { p_contract_id: contractId, p_actor_id: actorId, p_fields: keys });
      }
      throw new ContractServiceError(409, 'missing_required_fields', 'Des informations obligatoires manquent : le contrat ne peut pas être généré.', { missing });
    }
    if (contract.status === 'PENDING_CUSTOMER_INFO') {
      await transition({ contractId, to: 'READY_FOR_GENERATION', actorId, expected: 'PENDING_CUSTOMER_INFO', missingFields: [] });
    }

    // Un contrat est un PDF imprimable : sans convertisseur, un modèle Word ne produirait qu'un .docx que ni l'aperçu ni
    // l'impression ne traitent. Refus AVANT tout verrouillage (aucun état modifié), sauf autorisation explicite.
    if (prepared.fileFormat === 'DOCX' && !rendererConfigFromEnv() && !docxOutputAllowed()) {
      throw new ContractServiceError(
        409,
        'RENDERER_NOT_CONFIGURED',
        'La conversion des modèles Word en PDF n’est pas configurée : le contrat ne peut pas être généré. Contactez l’administrateur de la plateforme.'
      );
    }

    // Une seule génération à la fois : la seconde demande échoue sur la garde de statut (409)
    const generation = await beginGeneration({ contractId, actorId, snapshot: buildSnapshot(prepared, contract) });

    let uploadedPath: string | null = null;
    let failed = false;

    /** Annule ce qui a été fait : fichier déposé supprimé, contrat ramené à « prêt » avec un code d'erreur court */
    const rollback = async (code: string) => {
      if (uploadedPath) {
        await removeGenerated(uploadedPath);
        uploadedPath = null;
      }
      try {
        await abortGeneration(contractId, generation, code);
      } catch (resetError) {
        // Le contrat reste en GENERATING : la reprise automatique le libérera après le délai
        logger.error('contracts.retour_a_l_etat_pret', { detail: resetError instanceof ContractServiceError ? resetError.code : 'erreur' });
      }
    };
    const fail = async (code: string, message: string, details?: unknown): Promise<never> => {
      await rollback(code);
      failed = true;
      throw new ContractServiceError(FAILURE_STATUS[code] ?? 500, code, message, details);
    };

    try {
      const rendered = await renderContractDocument({
        fileFormat: prepared.fileFormat,
        originalBytes: prepared.originalBytes as Uint8Array,
        mappings: prepared.mappings,
        values: prepared.renderValues,
        sections: prepared.sections,
        clauses: prepared.clauses,
        renderer: rendererConfigFromEnv(),
      });
      if (rendered.issues.length > 0) {
        return await fail('FILL_ISSUES', 'Certains champs ne peuvent pas être imprimés : corrigez-les puis relancez la génération.', {
          issues: rendered.issues.map((issue) => ({ fieldKey: issue.fieldKey, code: issue.code, message: issue.message })),
        });
      }

      const isPdf = rendered.kind === 'PDF';
      const bytes = isPdf ? rendered.bytes : rendered.docxBytes;
      const sha256 = isPdf ? rendered.info.sha256 : createHash('sha256').update(bytes).digest('hex');
      const path = `generated/${agencyId}/${contract.booking_id}/${contractId}/contract-${generation}.${isPdf ? 'pdf' : 'docx'}`;

      const supabase = await requireServiceRoleClient('contracts.generation.upload');
      const { error: uploadError } = await supabase.storage.from(CONTRACTS_BUCKET).upload(path, Buffer.from(bytes), {
        contentType: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        upsert: false,
      });
      if (uploadError) {
        logger.error('contracts.depot_du_contrat_genere_impossible', { error: uploadError });
        return await fail('STORAGE_UNAVAILABLE', 'Le contrat n’a pas pu être enregistré. Réessayez dans un instant.');
      }
      uploadedPath = path;

      await completeGeneration({ contractId, generation, actorId, path, sha256, size: bytes.length });
      uploadedPath = null;
      return {
        contractId,
        reference: contract.contract_reference,
        status: 'GENERATED',
        alreadyGenerated: false,
        generation,
        file: { kind: isPdf ? 'PDF' : 'DOCX', sha256, size: bytes.length, pageCount: isPdf ? rendered.info.pageCount : null },
      };
    } catch (error) {
      if (failed) throw error;
      if (error instanceof RenderError) return fail(error.code, error.message);
      if (error instanceof ContractServiceError) {
        // Échec d'une étape (changement d'état, conflit) : on nettoie, puis on renvoie l'erreur d'origine
        await rollback(error.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 60).padEnd(3, '_'));
        throw error;
      }
      logger.error('contracts.generation_interrompue', { detail: error instanceof Error ? error.name : 'erreur' });
      return fail('GENERATION_FAILED', 'La génération du contrat a échoué. Réessayez dans un instant.');
    }
  },

  /** Lien temporaire (60 s) vers le contrat généré, pour l'aperçu (inline) ou l'impression / le téléchargement */
  async fileUrl(agencyId: string, contractId: string, disposition: 'inline' | 'attachment' = 'inline') {
    const contract = await loadContract(agencyId, contractId);
    if (!contract.generated_file_path) throw new ContractServiceError(404, 'not_generated', 'Ce contrat n’a pas encore été généré.');
    // Défense en profondeur (la base l'impose déjà à l'enregistrement) : jamais un lien vers un fichier hors du dossier de l'agence et du contrat
    if (!contract.generated_file_path.startsWith(`generated/${agencyId}/${contract.booking_id}/${contract.id}/`)) {
      throw new ContractServiceError(500, 'path_invalid', 'Le document est indisponible.');
    }
    const isDocx = contract.generated_file_path.endsWith('.docx');
    const fileName = `contrat-${contract.contract_reference}.${isDocx ? 'docx' : 'pdf'}`;

    const supabase = await requireServiceRoleClient('contracts.generation.file_url');
    // Un fichier Word ne s'affiche pas dans le navigateur : toujours en téléchargement
    const download = disposition === 'attachment' || isDocx ? { download: fileName } : undefined;
    const { data, error } = await supabase.storage.from(CONTRACTS_BUCKET).createSignedUrl(contract.generated_file_path, SIGNED_URL_SECONDS, download);
    if (error || !data?.signedUrl) {
      logger.error('contracts.lien_temporaire_impossible', { error });
      throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le document n’est pas disponible pour le moment.');
    }
    return { url: data.signedUrl, expiresInSeconds: SIGNED_URL_SECONDS, fileName, kind: isDocx ? ('DOCX' as const) : ('PDF' as const) };
  },

  /** Relecture puis passage à la signature : UNDER_REVIEW puis READY_FOR_SIGNATURE (le contrat doit déjà être généré) */
  async advance(agencyId: string, actorId: string, contractId: string, step: 'review' | 'ready_for_signature'): Promise<{ status: string }> {
    const contract = await loadContract(agencyId, contractId);
    const to = step === 'review' ? 'UNDER_REVIEW' : 'READY_FOR_SIGNATURE';
    await transition({ contractId, to, actorId, expected: contract.status });
    return { status: to };
  },
};
