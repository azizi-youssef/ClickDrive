import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { createClient } from '@/lib/supabase/server';
import type { ContractLanguage, ContractVehicleType } from '@/lib/validations/contracts';
import { ContractFileError, validateContractFile, type ContractFileFormat, type ContractFileWarning, type AcroField } from './file-validation';
import {
  CONTRACTS_BUCKET,
  ContractServiceError,
  assertTemplateOfAgency,
  assertVersionOfTemplate,
  dbFailure,
  failFromCode,
} from './service-shared';
import { validateVersionForFinalize } from './configuration.service';

export { CONTRACTS_BUCKET, ContractServiceError };

/**
 * Modèles de contrat des agences : dépôt, versions, finalisation, activation, archivage.
 *
 * - Les LECTURES utilisent la session de l'utilisateur : la RLS (contracts.read sur l'agence) s'applique en plus du
 *   contrôle de la route.
 * - Les ÉCRITURES passent par des fonctions SQL réservées au serveur, qui revérifient l'acteur (contracts.manage)
 *   sur l'agence et écrivent l'audit dans la même transaction. Le fichier d'origine est déposé dans le bucket privé
 *   AVANT l'enregistrement et supprimé si l'enregistrement échoue : ni fichier orphelin, ni version sans fichier.
 * - Le fichier d'origine n'est jamais modifié (chemin unique par version, dépôt sans écrasement).
 */

const SIGNED_URL_SECONDS = 60;

export type ContractTemplateVersionSummary = {
  id: string;
  versionNumber: number;
  fileFormat: ContractFileFormat;
  fileName: string;
  fileSize: number;
  pageCount: number | null;
  changeSummary: string | null;
  finalizedAt: string | null;
  createdAt: string;
  isActive: boolean;
};

export type ContractTemplateSummary = {
  id: string;
  name: string;
  vehicleType: ContractVehicleType;
  language: ContractLanguage;
  status: 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  activeVersionId: string | null;
  updatedAt: string;
  versions: ContractTemplateVersionSummary[];
};

export type UploadAnalysis = {
  format: ContractFileFormat;
  pageCount: number | null;
  acroFields: AcroField[];
  placeholders: string[];
  warnings: ContractFileWarning[];
};

type Upload = { bytes: Uint8Array; fileName: string; declaredMime: string };

function originalPath(agencyId: string, templateId: string, versionId: string): string {
  return `templates/${agencyId}/${templateId}/${versionId}/original`;
}

async function removeObject(path: string): Promise<void> {
  try {
    const supabase = await requireServiceRoleClient('contracts.template.cleanup');
    const { error } = await supabase.storage.from(CONTRACTS_BUCKET).remove([path]);
    if (error) console.error('[Contracts] Nettoyage du fichier impossible :', error.message);
  } catch (error) {
    console.error('[Contracts] Nettoyage du fichier impossible :', error instanceof Error ? error.message : error);
  }
}

/** Valide puis dépose le fichier ; une erreur de validation devient une réponse 422 au message clair */
async function validateAndStore(agencyId: string, templateId: string, versionId: string, upload: Upload) {
  let validated;
  try {
    validated = await validateContractFile(upload);
  } catch (error) {
    if (error instanceof ContractFileError) throw new ContractServiceError(422, error.code, error.message);
    throw error;
  }

  const supabase = await requireServiceRoleClient('contracts.template.upload');
  const path = originalPath(agencyId, templateId, versionId);
  const { error } = await supabase.storage
    .from(CONTRACTS_BUCKET)
    .upload(path, Buffer.from(upload.bytes), { contentType: validated.mimeType, upsert: false });
  if (error) {
    console.error('[Contracts] Dépôt du fichier impossible :', error.message);
    throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le fichier n’a pas pu être enregistré. Réessayez dans un instant.');
  }
  return { validated, path };
}

export const contractTemplatesService = {
  /** Liste des modèles de l'agence avec leurs versions (RLS : contracts.read) */
  async list(agencyId: string): Promise<ContractTemplateSummary[]> {
    const supabase = await createClient();
    if (!supabase) throw new ContractServiceError(503, 'UNAVAILABLE', 'Service indisponible.');

    const [templates, versions] = await Promise.all([
      supabase
        .from('agency_contract_templates')
        .select('id, name, vehicle_type, language, status, active_version_id, updated_at')
        .eq('agency_id', agencyId)
        .neq('status', 'ARCHIVED')
        .order('updated_at', { ascending: false }),
      supabase
        .from('agency_contract_template_versions')
        .select('id, template_id, version_number, file_format, original_file_name, original_file_size, page_count, change_summary, finalized_at, created_at')
        .eq('agency_id', agencyId)
        .order('version_number', { ascending: false }),
    ]);
    if (templates.error || versions.error) {
      console.error('[Contracts] Lecture des modèles impossible :', (templates.error ?? versions.error)?.message);
      throw new ContractServiceError(500, 'READ_FAILED', 'Les modèles n’ont pas pu être chargés.');
    }

    const byTemplate = new Map<string, ContractTemplateVersionSummary[]>();
    const activeIds = new Map((templates.data ?? []).map((row) => [row.id as string, row.active_version_id as string | null]));
    for (const row of versions.data ?? []) {
      const list = byTemplate.get(row.template_id as string) ?? [];
      list.push({
        id: row.id as string,
        versionNumber: row.version_number as number,
        fileFormat: row.file_format as ContractFileFormat,
        fileName: row.original_file_name as string,
        fileSize: row.original_file_size as number,
        pageCount: (row.page_count as number | null) ?? null,
        changeSummary: (row.change_summary as string | null) ?? null,
        finalizedAt: (row.finalized_at as string | null) ?? null,
        createdAt: row.created_at as string,
        isActive: activeIds.get(row.template_id as string) === row.id,
      });
      byTemplate.set(row.template_id as string, list);
    }

    return (templates.data ?? []).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      vehicleType: row.vehicle_type as ContractVehicleType,
      language: row.language as ContractLanguage,
      status: row.status as ContractTemplateSummary['status'],
      activeVersionId: (row.active_version_id as string | null) ?? null,
      updatedAt: row.updated_at as string,
      versions: byTemplate.get(row.id as string) ?? [],
    }));
  },

  /** Nouveau modèle + version 1 (brouillon) */
  async create(input: {
    agencyId: string;
    actorId: string;
    name: string;
    vehicleType: ContractVehicleType;
    language: ContractLanguage;
    upload: Upload;
  }): Promise<{ templateId: string; versionId: string; analysis: UploadAnalysis }> {
    const templateId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const { validated, path } = await validateAndStore(input.agencyId, templateId, versionId, input.upload);

    const supabase = await requireServiceRoleClient('contracts.template.create');
    const { data, error } = await supabase.rpc('contract_template_create', {
      p_agency_id: input.agencyId,
      p_actor_id: input.actorId,
      p_template_id: templateId,
      p_version_id: versionId,
      p_name: input.name,
      p_vehicle_type: input.vehicleType,
      p_language: input.language,
      p_file_path: path,
      p_file_name: validated.fileName,
      p_file_sha256: validated.sha256,
      p_file_size: validated.size,
      p_file_format: validated.format,
      p_page_count: validated.pageCount,
      p_mapping_config: {},
    });
    const result = (data ?? {}) as { ok?: boolean; code?: string };
    if (error || !result.ok) {
      await removeObject(path);
      if (error) {
        console.error('[Contracts] Création du modèle impossible :', error.code, error.message);
        throw new ContractServiceError(500, 'CREATE_FAILED', 'Le modèle n’a pas pu être enregistré.');
      }
      failFromCode(result.code);
    }
    return {
      templateId,
      versionId,
      analysis: {
        format: validated.format,
        pageCount: validated.pageCount,
        acroFields: validated.acroFields,
        placeholders: validated.placeholders,
        warnings: validated.warnings,
      },
    };
  },

  /** Nouvelle version (brouillon) d'un modèle de l'agence */
  async addVersion(input: {
    agencyId: string;
    actorId: string;
    templateId: string;
    changeSummary?: string;
    upload: Upload;
  }): Promise<{ versionId: string; versionNumber: number; analysis: UploadAnalysis }> {
    const versionId = crypto.randomUUID();
    const { validated, path } = await validateAndStore(input.agencyId, input.templateId, versionId, input.upload);

    const supabase = await requireServiceRoleClient('contracts.template.add_version');
    const { data, error } = await supabase.rpc('contract_template_add_version', {
      p_agency_id: input.agencyId,
      p_actor_id: input.actorId,
      p_template_id: input.templateId,
      p_version_id: versionId,
      p_file_path: path,
      p_file_name: validated.fileName,
      p_file_sha256: validated.sha256,
      p_file_size: validated.size,
      p_file_format: validated.format,
      p_page_count: validated.pageCount,
      p_change_summary: input.changeSummary ?? null,
      p_mapping_config: {},
    });
    const result = (data ?? {}) as { ok?: boolean; code?: string; versionNumber?: number };
    if (error || !result.ok) {
      await removeObject(path);
      if (error) {
        console.error('[Contracts] Ajout de version impossible :', error.code, error.message);
        throw new ContractServiceError(500, 'VERSION_FAILED', 'La version n’a pas pu être enregistrée.');
      }
      failFromCode(result.code);
    }
    return {
      versionId,
      versionNumber: Number(result.versionNumber),
      analysis: {
        format: validated.format,
        pageCount: validated.pageCount,
        acroFields: validated.acroFields,
        placeholders: validated.placeholders,
        warnings: validated.warnings,
      },
    };
  },

  async finalize(agencyId: string, actorId: string, templateId: string, versionId: string): Promise<void> {
    const version = await assertVersionOfTemplate(agencyId, templateId, versionId);
    if (version.finalized_at) failFromCode('already_finalized');
    // Le document et sa configuration doivent être cohérents AVANT de figer la version (irréversible)
    await validateVersionForFinalize(agencyId, templateId, versionId);
    const supabase = await requireServiceRoleClient('contracts.template.finalize');
    const { data, error } = await supabase.rpc('contract_template_version_finalize', { p_version_id: versionId, p_actor_id: actorId });
    if (error) throw dbFailure('finalisation', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string };
    if (!result.ok) failFromCode(result.code);
  },

  async activate(agencyId: string, actorId: string, templateId: string, versionId: string): Promise<void> {
    await assertTemplateOfAgency(agencyId, templateId);
    const supabase = await requireServiceRoleClient('contracts.template.activate');
    const { data, error } = await supabase.rpc('contract_template_set_active', {
      p_template_id: templateId,
      p_version_id: versionId,
      p_actor_id: actorId,
    });
    if (error) throw dbFailure('activation', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string };
    if (!result.ok) failFromCode(result.code);
  },

  async deactivate(agencyId: string, actorId: string, templateId: string): Promise<void> {
    await assertTemplateOfAgency(agencyId, templateId);
    const supabase = await requireServiceRoleClient('contracts.template.deactivate');
    const { data, error } = await supabase.rpc('contract_template_deactivate', { p_template_id: templateId, p_actor_id: actorId });
    if (error) throw dbFailure('désactivation', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string };
    if (!result.ok) failFromCode(result.code);
  },

  async archive(agencyId: string, actorId: string, templateId: string): Promise<void> {
    const supabase = await requireServiceRoleClient('contracts.template.archive');
    const { data, error } = await supabase.rpc('contract_template_archive', {
      p_agency_id: agencyId,
      p_template_id: templateId,
      p_actor_id: actorId,
    });
    if (error) throw dbFailure('archivage', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string };
    if (!result.ok) failFromCode(result.code);
  },

  /** Abandonne un brouillon (jamais une version finalisée) et supprime son fichier d'origine */
  async discardDraft(agencyId: string, actorId: string, templateId: string, versionId: string): Promise<void> {
    await assertVersionOfTemplate(agencyId, templateId, versionId);
    const supabase = await requireServiceRoleClient('contracts.template.discard');
    const { data, error } = await supabase.rpc('contract_template_discard_draft', {
      p_agency_id: agencyId,
      p_version_id: versionId,
      p_actor_id: actorId,
    });
    if (error) throw dbFailure('abandon du brouillon', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string; filePath?: string };
    if (!result.ok) failFromCode(result.code);
    if (result.filePath) await removeObject(result.filePath);
  },

  /** Lien temporaire (60 s) vers le fichier d'origine, pour l'aperçu ou le téléchargement */
  async originalUrl(agencyId: string, templateId: string, versionId: string): Promise<{ url: string; expiresInSeconds: number; fileName: string }> {
    const version = await assertVersionOfTemplate(agencyId, templateId, versionId);
    // Défense en profondeur (la base impose le chemin à l'enregistrement) : jamais un lien vers un fichier d'une autre agence
    if (!String(version.original_file_path).startsWith(`templates/${agencyId}/`)) {
      throw new ContractServiceError(500, 'path_invalid', 'Le document est indisponible.');
    }
    const supabase = await requireServiceRoleClient('contracts.template.original_url');
    const { data, error } = await supabase.storage
      .from(CONTRACTS_BUCKET)
      .createSignedUrl(version.original_file_path as string, SIGNED_URL_SECONDS, { download: version.original_file_name as string });
    if (error || !data?.signedUrl) {
      console.error('[Contracts] Lien temporaire impossible :', error?.message);
      throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le document n’est pas disponible pour le moment.');
    }
    return { url: data.signedUrl, expiresInSeconds: SIGNED_URL_SECONDS, fileName: version.original_file_name as string };
  },
};
