import { logger } from '@/lib/observability/logger';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';

/** Éléments communs aux services de contrats : bucket privé, erreurs métier, contrôles d'appartenance à l'agence */

export const CONTRACTS_BUCKET = 'clickdrive-contracts';

export class ContractServiceError extends Error {
  readonly status: number;
  readonly code: string;
  /** Détails destinés à l'utilisateur (liste de problèmes de configuration) : jamais de donnée personnelle ni d'erreur interne */
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ContractServiceError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const DB_CODE_ERRORS: Record<string, [number, string]> = {
  forbidden: [403, 'Accès refusé.'],
  not_found: [404, 'Modèle introuvable.'],
  name_invalid: [400, 'Le nom du modèle est invalide.'],
  draft_exists: [409, 'Une version en brouillon existe déjà : finalisez-la ou abandonnez-la avant d’en importer une autre.'],
  template_archived: [409, 'Ce modèle est archivé.'],
  template_active: [409, 'Désactivez ce modèle avant de l’archiver.'],
  already_archived: [409, 'Ce modèle est déjà archivé.'],
  already_finalized: [409, 'Cette version est déjà finalisée.'],
  version_finalized: [409, 'Une version finalisée est figée : créez une nouvelle version pour la modifier.'],
  version_not_finalized: [409, 'Finalisez la version avant de l’activer.'],
  not_active: [409, 'Ce modèle n’est pas actif.'],
  file_path_invalid: [500, 'Le fichier n’a pas pu être enregistré.'],
  payload_invalid: [400, 'Configuration invalide.'],
  payload_too_large: [413, 'La configuration est trop volumineuse.'],
  modification_not_confirmed: [422, 'Confirmez explicitement la modification du texte d’une clause d’origine.'],
  booking_not_eligible: [409, 'Cette réservation n’est pas éligible : un contrat se prépare une fois la demande acceptée par l’agence.'],
  no_template: [409, 'Aucun modèle de contrat actif pour ce type de véhicule : importez et activez un modèle dans « Documents et contrats ».'],
  ambiguous_template: [409, 'Plusieurs modèles actifs correspondent à ce type de véhicule dans d’autres langues : activez un modèle dans la langue du client.'],
  transition_conflict: [409, 'Le contrat a été modifié entre-temps : actualisez la page.'],
  invalid_transition: [409, 'Cette action n’est pas possible dans l’état actuel du contrat.'],
  invalid_state: [409, 'Cette action n’est pas possible dans l’état actuel du contrat.'],
  generation_in_progress: [409, 'Une génération est déjà en cours pour ce contrat.'],
  not_generating: [409, 'Aucune génération en cours pour ce contrat.'],
  stale_generation: [409, 'Cette génération a été remplacée par une plus récente : actualisez la page.'],
  snapshot_required: [500, 'Les données du contrat n’ont pas pu être préparées.'],
  file_invalid: [500, 'Le fichier du contrat n’a pas pu être enregistré.'],
  actor_required: [403, 'Accès refusé.'],
  reason_required: [422, 'Indiquez le motif (3 caractères minimum).'],
  missing_fields_remaining: [409, 'Des informations obligatoires manquent encore.'],
  no_contract: [404, 'Aucun contrat en cours pour cette réservation.'],
  contract_not_collecting: [409, 'Ce contrat ne demande plus d’informations.'],
};

export function failFromCode(code: unknown): never {
  const [status, message] = DB_CODE_ERRORS[String(code)] ?? [500, 'L’opération n’a pas pu être enregistrée.'];
  throw new ContractServiceError(status, String(code), message);
}

export function dbFailure(action: string, error: { code?: string; message: string }): ContractServiceError {
  logger.error('contracts.action_failed', { action, error });
  // Seul le code technique court (SQLSTATE ou PGRST…) est affiché : il aide au diagnostic sans exposer le message interne
  const reference = typeof error.code === 'string' && /^[0-9A-Z]{5,8}$/.test(error.code) ? ` (réf. ${error.code})` : '';
  return new ContractServiceError(500, 'DB_FAILED', `L’opération n’a pas pu être enregistrée${reference}.`);
}

/** Le modèle appartient bien à l'agence de l'URL (jamais un identifiant d'une autre agence) */
export async function assertTemplateOfAgency(agencyId: string, templateId: string): Promise<void> {
  const supabase = await requireServiceRoleClient('contracts.template.lookup');
  const { data, error } = await supabase
    .from('agency_contract_templates')
    .select('id')
    .eq('id', templateId)
    .eq('agency_id', agencyId)
    .maybeSingle();
  if (error) throw dbFailure('lecture du modèle', error);
  if (!data) throw new ContractServiceError(404, 'not_found', 'Modèle introuvable.');
}

/** La version appartient au modèle et à l'agence de l'URL ; une version d'une autre agence est « introuvable » */
export async function assertVersionOfTemplate(agencyId: string, templateId: string, versionId: string) {
  const supabase = await requireServiceRoleClient('contracts.version.lookup');
  const { data, error } = await supabase
    .from('agency_contract_template_versions')
    .select('id, original_file_path, original_file_name, original_file_sha256, file_format, finalized_at, customization_config')
    .eq('id', versionId)
    .eq('template_id', templateId)
    .eq('agency_id', agencyId)
    .maybeSingle();
  if (error) throw dbFailure('lecture de la version', error);
  if (!data) throw new ContractServiceError(404, 'not_found', 'Version introuvable.');
  return data as Record<string, unknown>;
}
