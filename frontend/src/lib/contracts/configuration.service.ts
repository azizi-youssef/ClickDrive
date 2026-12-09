import { logger } from '@/lib/observability/logger';
import { createHash } from 'node:crypto';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { createClient } from '@/lib/supabase/server';
import { resolveLocale, type Locale } from '@/lib/i18n/config';
import { configurationInputSchema, type ConfigurationInput } from './configuration-schema';
import { buildContractData, type AgencySource, type BookingSource, type CustomerDetailsSource, type VehicleSource } from './contract-data';
import { applyFieldCustomization, orphanFieldSettings, readCustomization, sanitizeClauseContent, type CustomizationConfig } from './customization';
import {
  acroTargetSchema,
  analyzePlaceholders,
  extractPlaceholders,
  maskForPreview,
  overlayTargetSchema,
  resolveFields,
  sanitizeText,
  validateMappings,
  type FieldMapping,
  type MappingType,
} from './engine';
import { CONTRACT_FIELDS, FORMATS_BY_TYPE, fieldDefinition, isKnownFieldPath, type FormatRule } from './fields';
import { validateContractFile, type ContractFileFormat } from './file-validation';
import {
  CONTRACTS_BUCKET,
  ContractServiceError,
  assertVersionOfTemplate,
  dbFailure,
  failFromCode,
} from './service-shared';

/**
 * Configuration d'une version de modèle : correspondances de champs, clauses, personnalisation.
 * Modifiable seulement tant que la version est un brouillon ; figée à la finalisation (déclencheurs de la base).
 */

export type ConfigIssue = { fieldKey?: string; message: string };

export type StoredMapping = {
  fieldKey: string;
  sourcePath: string;
  mappingType: MappingType;
  required: boolean;
  format: FormatRule | null;
  target: Record<string, unknown>;
};

export type StoredClause = {
  title: string;
  content: string;
  position: number;
  enabled: boolean;
  origin: 'ORIGINAL' | 'AGENCY_ADDED';
  contentModified: boolean;
  modificationConfirmedAt: string | null;
};

function invalid(issues: ConfigIssue[]): never {
  throw new ContractServiceError(422, 'CONFIGURATION_INVALID', 'La configuration du modèle comporte des erreurs à corriger.', { issues });
}

/** Ligne de la table → correspondance ; le format choisi est rangé dans la cible (colonne JSON) */
function toMapping(row: Record<string, unknown>): FieldMapping {
  const { format, ...target } = (row.target_configuration as Record<string, unknown> | null) ?? {};
  const known = (Object.values(FORMATS_BY_TYPE).flat() as string[]).includes(String(format));
  return {
    fieldKey: String(row.field_key),
    sourcePath: String(row.source_path),
    mappingType: row.mapping_type as MappingType,
    required: Boolean(row.required),
    format: known ? (format as FormatRule) : undefined,
    target,
  };
}

/** Vérifie les variables des clauses et les réglages de champs orphelins (partagé entre enregistrement et finalisation). */
function appendClauseAndOrphanIssues(
  issues: ConfigIssue[],
  mappings: FieldMapping[],
  implicitKeys: string[],
  customization: CustomizationConfig,
  clauses: Array<{ title: string; content: string }>
): void {
  const allowed = new Set(mappings.map((mapping) => mapping.fieldKey));
  for (const clause of clauses) {
    for (const name of extractPlaceholders(clause.content)) {
      if (!allowed.has(name) && !isKnownFieldPath(name)) {
        issues.push({ message: `Clause « ${clause.title} » : variable inconnue {{${name}}}.` });
      }
    }
  }
  for (const orphan of orphanFieldSettings(mappings, implicitKeys, customization)) {
    if (!isKnownFieldPath(orphan)) {
      issues.push({ fieldKey: orphan, message: 'Réglage de visibilité ou d’obligation sur un champ qui n’existe pas.' });
    }
  }
}

export const configurationService = {
  /** Configuration d'une version et registre des champs disponibles (lecture sous RLS : contracts.read) */
  async get(agencyId: string, templateId: string, versionId: string) {
    const supabase = await createClient();
    if (!supabase) throw new ContractServiceError(503, 'UNAVAILABLE', 'Service indisponible.');

    // Pas de sélection imbriquée : les clés étrangères composites rendent la jointure automatique ambiguë ; le modèle est lu à part
    const [version, mappings, clauses, templateRow] = await Promise.all([
      supabase
        .from('agency_contract_template_versions')
        .select('id, template_id, file_format, page_count, customization_config, finalized_at')
        .eq('id', versionId)
        .eq('template_id', templateId)
        .eq('agency_id', agencyId)
        .maybeSingle(),
      supabase
        .from('agency_contract_field_mappings')
        .select('field_key, source_path, mapping_type, required, target_configuration')
        .eq('template_version_id', versionId)
        .eq('agency_id', agencyId)
        .order('field_key'),
      supabase
        .from('contract_clauses')
        .select('title, content, position, is_enabled, origin, content_modified, modification_confirmed_at')
        .eq('template_version_id', versionId)
        .eq('agency_id', agencyId)
        .order('position'),
      supabase.from('agency_contract_templates').select('vehicle_type, language').eq('id', templateId).eq('agency_id', agencyId).maybeSingle(),
    ]);
    if (version.error || mappings.error || clauses.error || templateRow.error) {
      logger.error('contracts.lecture_de_la_configuration_impossible', { detail: (version.error ?? mappings.error ?? clauses.error ?? templateRow.error)?.message });
      throw new ContractServiceError(500, 'READ_FAILED', 'La configuration n’a pas pu être chargée.');
    }
    if (!version.data) throw new ContractServiceError(404, 'not_found', 'Version introuvable.');

    const template = templateRow.data as { vehicle_type: string; language: string } | null;
    return {
      version: {
        id: version.data.id as string,
        templateId,
        fileFormat: version.data.file_format as ContractFileFormat,
        pageCount: (version.data.page_count as number | null) ?? null,
        finalizedAt: (version.data.finalized_at as string | null) ?? null,
        vehicleType: template?.vehicle_type ?? null,
        language: template?.language ?? null,
      },
      mappings: (mappings.data ?? []).map((row) => {
        const mapping = toMapping(row as Record<string, unknown>);
        return { ...mapping, format: mapping.format ?? null } as StoredMapping;
      }),
      clauses: (clauses.data ?? []).map(
        (row): StoredClause => ({
          title: row.title as string,
          content: row.content as string,
          position: row.position as number,
          enabled: Boolean(row.is_enabled),
          origin: row.origin as StoredClause['origin'],
          contentModified: Boolean(row.content_modified),
          modificationConfirmedAt: (row.modification_confirmed_at as string | null) ?? null,
        })
      ),
      customization: readCustomization(version.data.customization_config),
      registry: { fields: CONTRACT_FIELDS, formats: FORMATS_BY_TYPE },
    };
  },

  /** Valide puis remplace la configuration d'un brouillon (une transaction SQL : correspondances, clauses, personnalisation) */
  async save(agencyId: string, actorId: string, templateId: string, versionId: string, rawInput: unknown): Promise<{ mappings: number; clauses: number }> {
    const version = await assertVersionOfTemplate(agencyId, templateId, versionId);
    if (version.finalized_at) failFromCode('version_finalized');

    const parsed = configurationInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      invalid(parsed.error.issues.slice(0, 20).map((issue) => ({ message: `${issue.path.join('.') || 'configuration'} : ${issue.message}` })));
    }
    const input: ConfigurationInput = parsed.data;
    const fileFormat = version.file_format as ContractFileFormat;

    const mappings: FieldMapping[] = input.mappings.map((mapping) => ({
      fieldKey: mapping.fieldKey,
      sourcePath: mapping.sourcePath,
      mappingType: mapping.mappingType,
      required: mapping.required,
      format: mapping.format as FormatRule | undefined,
      target: mapping.target,
    }));

    const issues: ConfigIssue[] = validateMappings(mappings, fileFormat).map((issue) => ({ fieldKey: issue.fieldKey, message: issue.message }));

    // Variables des clauses : un chemin ClickDrive ou un champ configuré, jamais une variable inventée
    const clauses = input.clauses.map((clause, index) => ({
      title: sanitizeText(clause.title).slice(0, 200),
      // Les variables sont lues sur le texte brut puis conservées par l'assainissement (qui retire toute autre accolade)
      content: sanitizeClauseContent(clause.content, 20000),
      position: index,
      enabled: clause.enabled,
      origin: clause.origin,
      contentModified: clause.contentModified,
      confirmModification: clause.confirmModification,
    }));
    const knownMappedKeys = mappings.map((mapping) => mapping.fieldKey).filter(isKnownFieldPath);
    appendClauseAndOrphanIssues(
      issues,
      mappings,
      knownMappedKeys,
      input.customization,
      input.clauses.map((clause) => ({ title: clause.title, content: clause.content }))
    );
    if (issues.length > 0) invalid(issues.slice(0, 50));

    // Cible normalisée (valeurs par défaut) ; le format choisi est rangé dans la même colonne JSON
    const rows = mappings.map((mapping) => {
      let target: Record<string, unknown> = {};
      if (mapping.mappingType === 'OVERLAY') target = overlayTargetSchema.parse(mapping.target ?? {});
      else if (mapping.mappingType === 'ACROFORM_FIELD') target = acroTargetSchema.parse(mapping.target ?? {});
      return {
        fieldKey: mapping.fieldKey,
        sourcePath: mapping.sourcePath,
        mappingType: mapping.mappingType,
        required: mapping.required,
        target: mapping.format ? { ...target, format: mapping.format } : target,
      };
    });

    const supabase = await requireServiceRoleClient('contracts.version.configure');
    const { data, error } = await supabase.rpc('contract_version_save_configuration', {
      p_agency_id: agencyId,
      p_version_id: versionId,
      p_actor_id: actorId,
      p_mappings: rows,
      p_clauses: clauses,
      p_customization: input.customization,
    });
    if (error) throw dbFailure('enregistrement de la configuration', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string; title?: string; mappings?: number; clauses?: number };
    if (!result.ok) {
      if (result.code === 'modification_not_confirmed') {
        throw new ContractServiceError(422, 'modification_not_confirmed', `Confirmez la modification de la clause « ${result.title ?? ''} » avant d’enregistrer.`);
      }
      failFromCode(result.code);
    }
    return { mappings: Number(result.mappings), clauses: Number(result.clauses) };
  },

  /**
   * Aperçu de la résolution des champs pour UNE réservation réelle de l'agence : quels champs sont renseignés, lesquels manquent.
   * Les données personnelles sont masquées dans la réponse ; seuls les champs d'identité absents sont listés.
   */
  async previewForBooking(agencyId: string, templateId: string, versionId: string, bookingId: string) {
    await assertVersionOfTemplate(agencyId, templateId, versionId);
    const prepared = await prepareResolution({ agencyId, versionId, bookingId });

    const fields = prepared.mappings.map((mapping) => {
      const def = fieldDefinition(mapping.sourcePath);
      const missing = prepared.resolved.missing.find((entry) => entry.fieldKey === mapping.fieldKey);
      const value = prepared.resolved.values[mapping.fieldKey] ?? '';
      return {
        fieldKey: mapping.fieldKey,
        label: def?.label ?? mapping.sourcePath,
        required: mapping.required,
        status: missing ? (missing.reason === 'invalid' ? 'invalid' : 'missing') : 'ok',
        sensitive: def?.sensitive ?? false,
        preview: missing || !def ? null : maskForPreview(def, value),
      };
    });

    return {
      vehicleTypeMatches: prepared.vehicleTypeMatches,
      fields,
      missingRequired: prepared.resolved.missingRequired.map((field) => ({ fieldKey: field.fieldKey, label: field.label })),
      ready: prepared.resolved.missingRequired.length === 0 && prepared.vehicleTypeMatches,
    };
  },
};

export type PreparedResolution = {
  version: Record<string, unknown>;
  fileFormat: ContractFileFormat;
  locale: Locale;
  vehicleTypeMatches: boolean;
  customization: CustomizationConfig;
  /** Correspondances finales : explicites + variables DOCX qui nomment un chemin ClickDrive, après personnalisation */
  mappings: FieldMapping[];
  resolved: ReturnType<typeof resolveFields>;
  /** Valeurs pour le rendu : champs résolus + chemins ClickDrive cités seulement dans les clauses */
  renderValues: Record<string, string>;
  clauses: Array<{ title: string; content: string }>;
  sections: Record<string, boolean>;
  /** Document d'origine (empreinte vérifiée) : lu pour un DOCX, ou à la demande (génération) */
  originalBytes: Uint8Array | null;
  sources: Awaited<ReturnType<typeof loadContractSources>>;
};

/**
 * Résolution complète des champs d'une version pour UNE réservation de l'agence, partagée par l'aperçu et la génération
 * (un seul chemin de calcul : ce qui est prévisualisé est ce qui sera généré). Tout est relu en base par le serveur.
 */
export async function prepareResolution(input: {
  agencyId: string;
  versionId: string;
  bookingId: string;
  withOriginal?: boolean;
}): Promise<PreparedResolution> {
  const { agencyId, versionId, bookingId } = input;
  const supabase = await requireServiceRoleClient('contracts.resolution');

  const { data: version, error: versionError } = await supabase
    .from('agency_contract_template_versions')
    .select('id, template_id, original_file_path, original_file_name, original_file_sha256, file_format, customization_config')
    .eq('id', versionId)
    .eq('agency_id', agencyId)
    .maybeSingle();
  if (versionError) throw dbFailure('lecture de la version', versionError);
  if (!version) throw new ContractServiceError(404, 'not_found', 'Version introuvable.');

  const [templateRow, mappingRows, clauseRows] = await Promise.all([
    supabase.from('agency_contract_templates').select('vehicle_type, language').eq('id', version.template_id as string).eq('agency_id', agencyId).maybeSingle(),
    supabase
      .from('agency_contract_field_mappings')
      .select('field_key, source_path, mapping_type, required, target_configuration')
      .eq('template_version_id', versionId)
      .eq('agency_id', agencyId),
    supabase
      .from('contract_clauses')
      .select('title, content, position, is_enabled')
      .eq('template_version_id', versionId)
      .eq('agency_id', agencyId)
      .order('position'),
  ]);
  const failure = templateRow.error ?? mappingRows.error ?? clauseRows.error;
  if (failure) throw dbFailure('lecture du modèle', failure);
  if (!templateRow.data) throw new ContractServiceError(404, 'not_found', 'Modèle introuvable.');

  const fileFormat = version.file_format as ContractFileFormat;
  const locale: Locale = resolveLocale(templateRow.data.language as string);
  const customization = readCustomization(version.customization_config);
  const explicit = (mappingRows.data ?? []).map((row) => toMapping(row as Record<string, unknown>));

  // Document d'origine : toujours pour un DOCX (variables implicites), et à la demande pour le rendu
  let originalBytes: Uint8Array | null = null;
  let implicit: FieldMapping[] = [];
  if (fileFormat === 'DOCX' || input.withOriginal) {
    const detected = await detectInDocument(version as Record<string, unknown>, agencyId);
    originalBytes = detected.bytes;
    if (fileFormat === 'DOCX') implicit = analyzePlaceholders(detected.placeholders, explicit).implicit;
  }
  const mappings = applyFieldCustomization([...explicit, ...implicit], customization);

  const sources = await loadContractSources(agencyId, bookingId);
  const data = buildContractData({ ...sources, customization });
  const resolved = resolveFields(mappings, data, locale);

  // Clauses activées ; un chemin ClickDrive cité seulement dans une clause est résolu sans devenir un champ du document
  const clauses = (clauseRows.data ?? [])
    .filter((row) => Boolean(row.is_enabled))
    .map((row) => ({ title: String(row.title), content: String(row.content) }));
  const cited = new Set(clauses.flatMap((clause) => extractPlaceholders(clause.content)));
  const clauseOnly: FieldMapping[] = [...cited]
    .filter((name) => !Object.hasOwn(resolved.values, name) && isKnownFieldPath(name))
    .map((name) => ({ fieldKey: name, sourcePath: name, mappingType: 'PLACEHOLDER', required: false }));
  const renderValues: Record<string, string> = { ...resolveFields(clauseOnly, data, locale).values, ...resolved.values };

  return {
    version: version as Record<string, unknown>,
    fileFormat,
    locale,
    vehicleTypeMatches: sources.vehicle.vehicle_type === templateRow.data.vehicle_type,
    customization,
    mappings,
    resolved,
    renderValues,
    clauses,
    sections: Object.fromEntries(customization.optionalSections.map((section) => [section.key, section.enabled])),
    originalBytes,
    sources,
  };
}

/**
 * Sources de confiance d'un contrat, relues en base : la réservation DOIT appartenir à l'agence (sinon « introuvable »),
 * le véhicule et les informations complémentaires sont ceux de cette réservation. Colonnes explicites uniquement.
 */
export async function loadContractSources(
  agencyId: string,
  bookingId: string
): Promise<{ agency: AgencySource; booking: BookingSource; vehicle: VehicleSource; details: CustomerDetailsSource }> {
  const supabase = await requireServiceRoleClient('contracts.sources');
  const { data: booking, error: bookingError } = await supabase
    .from('bookings')
    .select(
      'id, vehicle_id, reference, booking_ref, customer_name, first_name, last_name, customer_email, customer_phone, cin, birth_date, customer_country, license_number, license_expiry, start_date, end_date, pickup_time, dropoff_time, pickup_location, dropoff_location, total_days, daily_price, total_price, deposit_amount'
    )
    .eq('id', bookingId)
    .eq('agency_id', agencyId)
    .maybeSingle();
  if (bookingError) throw dbFailure('lecture de la réservation', bookingError);
  if (!booking) throw new ContractServiceError(404, 'not_found', 'Réservation introuvable.');

  const [agency, vehicle, details] = await Promise.all([
    supabase.from('agencies').select('name, address, phone, email').eq('id', agencyId).maybeSingle(),
    supabase.from('vehicles').select('brand, model, year, license_plate, vehicle_type, fuel').eq('id', booking.vehicle_id as string).eq('agency_id', agencyId).maybeSingle(),
    supabase
      .from('contract_customer_details')
      .select('passport_number, customer_address, license_issue_date, license_category')
      .eq('booking_id', bookingId)
      .eq('agency_id', agencyId)
      .maybeSingle(),
  ]);
  const failure = agency.error ?? vehicle.error ?? details.error;
  if (failure) throw dbFailure('lecture des données du contrat', failure);
  if (!agency.data || !vehicle.data) throw new ContractServiceError(404, 'not_found', 'Réservation introuvable.');

  return {
    agency: agency.data as AgencySource,
    booking: booking as BookingSource,
    vehicle: vehicle.data as VehicleSource,
    details: (details.data as CustomerDetailsSource) ?? null,
  };
}

/** Relit le document d'origine (stockage privé), vérifie son empreinte puis l'analyse de nouveau */
async function detectInDocument(
  version: Record<string, unknown>,
  agencyId: string
): Promise<{ bytes: Uint8Array; placeholders: string[]; acroFields: string[]; pageCount: number | null }> {
  const supabase = await requireServiceRoleClient('contracts.version.original');
  const path = String(version.original_file_path);
  if (!path.startsWith(`templates/${agencyId}/`)) throw new ContractServiceError(500, 'ORIGINAL_UNAVAILABLE', 'Le document d’origine est indisponible.');

  const { data, error } = await supabase.storage.from(CONTRACTS_BUCKET).download(path);
  if (error || !data) {
    logger.error('contracts.document_d_origine_illisible', { error });
    throw new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'Le document d’origine n’est pas disponible pour le moment.');
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  const expected = String(version.original_file_sha256 ?? '');
  if (expected && createHash('sha256').update(bytes).digest('hex') !== expected) {
    logger.error('contracts.empreinte_du_document_d_origine', { detail: version.id });
    throw new ContractServiceError(500, 'ORIGINAL_ALTERED', 'Le document d’origine ne correspond plus à celui importé : contactez le support.');
  }
  const validated = await validateContractFile({
    bytes,
    fileName: String(version.original_file_name),
    declaredMime: '',
  });
  return { bytes, placeholders: validated.placeholders, acroFields: validated.acroFields.map((field) => field.name), pageCount: validated.pageCount };
}

/**
 * Contrôle de cohérence avant de figer une version (irréversible) : correspondances valides, variables du document toutes
 * connues (une variable inconnue n'est jamais évaluée : elle bloque), champs de formulaire PDF existants, positions dans les pages.
 */
export async function validateVersionForFinalize(agencyId: string, templateId: string, versionId: string): Promise<void> {
  const supabase = await requireServiceRoleClient('contracts.version.validate');
  const [versionRow, mappingRows, clauseRows] = await Promise.all([
    supabase
      .from('agency_contract_template_versions')
      .select('id, original_file_path, original_file_name, original_file_sha256, file_format, page_count, customization_config')
      .eq('id', versionId)
      .eq('template_id', templateId)
      .eq('agency_id', agencyId)
      .maybeSingle(),
    supabase
      .from('agency_contract_field_mappings')
      .select('field_key, source_path, mapping_type, required, target_configuration')
      .eq('template_version_id', versionId)
      .eq('agency_id', agencyId),
    supabase.from('contract_clauses').select('title, content').eq('template_version_id', versionId).eq('agency_id', agencyId),
  ]);
  const failure = versionRow.error ?? mappingRows.error ?? clauseRows.error;
  if (failure) throw dbFailure('contrôle de la configuration', failure);
  if (!versionRow.data) throw new ContractServiceError(404, 'not_found', 'Version introuvable.');

  const version = versionRow.data as Record<string, unknown>;
  const fileFormat = version.file_format as ContractFileFormat;
  const mappings = (mappingRows.data ?? []).map((row) => toMapping(row as Record<string, unknown>));
  const customization: CustomizationConfig = readCustomization(version.customization_config);
  const issues: ConfigIssue[] = validateMappings(mappings, fileFormat).map((issue) => ({ fieldKey: issue.fieldKey, message: issue.message }));

  const detected = await detectInDocument(version, agencyId);
  let implicitKeys: string[] = [];
  if (fileFormat === 'DOCX') {
    const { implicit, unknown } = analyzePlaceholders(detected.placeholders, mappings);
    implicitKeys = implicit.map((mapping) => mapping.fieldKey);
    for (const name of unknown) issues.push({ fieldKey: name, message: `Variable inconnue dans le document : {{${name}}}. Associez-la à un champ ClickDrive ou retirez-la du document.` });
    if (mappings.length === 0 && implicit.length === 0) issues.push({ message: 'Le document ne contient aucune variable {{…}} : ajoutez-en ou importez un PDF à positionner.' });
  } else if (fileFormat === 'PDF_ACROFORM') {
    const names = new Set(detected.acroFields);
    for (const mapping of mappings) {
      const fieldName = String((mapping.target ?? {}).fieldName ?? '');
      if (!names.has(fieldName)) issues.push({ fieldKey: mapping.fieldKey, message: `Le champ « ${fieldName} » n’existe pas dans le formulaire PDF.` });
    }
    if (mappings.length === 0) issues.push({ message: 'Associez au moins un champ du formulaire PDF à une donnée ClickDrive.' });
  } else {
    const pages = Number(version.page_count) || detected.pageCount || 1;
    for (const mapping of mappings) {
      const page = Number((mapping.target ?? {}).page);
      if (!Number.isInteger(page) || page < 1 || page > pages) issues.push({ fieldKey: mapping.fieldKey, message: `Page ${page || '?'} hors du document (${pages} page${pages > 1 ? 's' : ''}).` });
    }
    if (mappings.length === 0) issues.push({ message: 'Positionnez au moins un champ sur le document.' });
  }

  appendClauseAndOrphanIssues(
    issues,
    mappings,
    implicitKeys,
    customization,
    (clauseRows.data ?? []).map((clause) => ({ title: String(clause.title), content: String(clause.content) }))
  );

  if (issues.length > 0) invalid(issues.slice(0, 50));
}
