import { z } from 'zod';
import type { Locale } from '@/lib/i18n/config';
import { formatDate, formatDecimal, formatNumber } from '@/lib/i18n/format';
import { intlTag } from '@/lib/i18n/config';
import { isValidDateOnly } from '@/lib/utils/date-only';
import {
  defaultFormat,
  fieldDefinition,
  isFormatAllowed,
  isKnownFieldPath,
  ALL_FORMATS,
  type FieldDefinition,
  type FormatRule,
} from './fields';
import type { ContractFileFormat } from './file-validation';

/**
 * Moteur de correspondance des champs d'un contrat.
 *
 * Garanties :
 *  - chemins sources en liste blanche (voir fields.ts), jamais d'évaluation de code ni de parcours de propriétés ;
 *  - une donnée absente reste ABSENTE : aucune valeur par défaut, aucune supposition (jamais d'IA) sur l'identité ou le
 *    juridique ; elle est signalée (obligatoire ou facultative) et rendue comme texte vide ;
 *  - les valeurs insérées sont assainies (caractères de contrôle, surcharges bidirectionnelles, accolades) : une valeur
 *    saisie par un client ne peut ni usurper l'affichage ni injecter une variable de modèle ;
 *  - dates et montants formatés par les formateurs de la plateforme, dans la langue du modèle.
 */

/** Valeurs brutes par chemin source, construites par `buildContractData` (aucune autre clé) */
export type ContractData = Readonly<Record<string, string | number | null>>;

export type MappingType = 'PLACEHOLDER' | 'ACROFORM_FIELD' | 'OVERLAY';

export const overlayTargetSchema = z
  .object({
    page: z.number().int().min(1).max(50),
    x: z.number().min(0).max(2000),
    y: z.number().min(0).max(2000),
    width: z.number().min(4).max(2000),
    height: z.number().min(4).max(2000),
    fontSize: z.number().min(6).max(24).default(10),
    align: z.enum(['left', 'center', 'right']).default('left'),
    maxLines: z.number().int().min(1).max(10).default(1),
    /** shrink : réduit la police ; truncate : coupe avec « … » ; error : l'aperçu signale le débordement */
    overflow: z.enum(['shrink', 'truncate', 'error']).default('error'),
    rtl: z.boolean().default(false),
  })
  .strict();

export const acroTargetSchema = z.object({ fieldName: z.string().trim().min(1).max(200) }).strict();

export type FieldMapping = {
  fieldKey: string;
  sourcePath: string;
  mappingType: MappingType;
  required: boolean;
  format?: FormatRule;
  /** Cible : position (surimpression) ou nom du champ AcroForm ; vide pour une variable de DOCX */
  target?: Record<string, unknown>;
};

export const FIELD_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,80}$/;
const PLACEHOLDER_PATTERN = /\{\{\s*([A-Za-z0-9_.-]{1,80})\s*\}\}/g;

/* ───────────────────────── Valeurs ───────────────────────── */

const MAX_VALUE_LENGTH = 300;

/** Texte inséré dans un document : sans contrôle, sans surcharge bidirectionnelle, sans accolades, sur une ligne */
export function sanitizeText(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/[‪-‮⁦-⁩]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_VALUE_LENGTH);
}

const DAY_LABELS: Record<Locale, readonly [string, string]> = {
  fr: ['jour', 'jours'],
  en: ['day', 'days'],
  es: ['día', 'días'],
  de: ['Tag', 'Tage'],
  nl: ['dag', 'dagen'],
  ar: ['يوم', 'أيام'],
};

const NO_BREAK_SPACE = ' ';

export type FormattedValue = { text: string | null; invalid: boolean };

/** Une valeur absente ou vide donne `text: null` ; une valeur présente mais illisible (date impossible…) est `invalid` */
export function formatFieldValue(def: FieldDefinition, raw: string | number | null | undefined, format: FormatRule, locale: Locale): FormattedValue {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { text: null, invalid: false };

  switch (def.type) {
    case 'text': {
      const text = sanitizeText(String(raw));
      if (!text) return { text: null, invalid: false };
      return { text: format === 'upper' ? text.toLocaleUpperCase(intlTag(locale)) : text, invalid: false };
    }
    case 'date': {
      if (typeof raw !== 'string' || !isValidDateOnly(raw)) return { text: null, invalid: true };
      return { text: formatDate(raw, locale, format === 'date_long' ? 'long' : 'short'), invalid: false };
    }
    case 'currency':
    case 'number': {
      const value = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(value) || (def.type === 'currency' && value < 0)) return { text: null, invalid: true };
      if (format === 'days') {
        const [one, many] = DAY_LABELS[locale];
        return { text: `${formatNumber(value, locale)}${NO_BREAK_SPACE}${value === 1 ? one : many}`, invalid: false };
      }
      const digits = Number.isInteger(value) ? formatNumber(value, locale) : formatDecimal(value, locale, 2);
      return { text: format === 'currency' ? `${digits}${NO_BREAK_SPACE}DH` : digits, invalid: false };
    }
  }
}

/** Valeur affichable dans un aperçu : les données personnelles sont masquées (jamais de CIN ni d'adresse en clair) */
export function maskForPreview(def: FieldDefinition, text: string): string {
  if (!def.sensitive) return text;
  const visible = text.length > 6 ? text.slice(-2) : '';
  return `${'•'.repeat(Math.min(Math.max(text.length - visible.length, 4), 10))}${visible}`;
}

/* ───────────────────────── Correspondances ───────────────────────── */

export type MappingIssueCode =
  | 'FIELD_KEY_INVALID'
  | 'FIELD_KEY_DUPLICATE'
  | 'KEY_PATH_CONFLICT'
  | 'SOURCE_UNKNOWN'
  | 'FORMAT_NOT_ALLOWED'
  | 'MAPPING_TYPE_MISMATCH'
  | 'TARGET_INVALID';

export type MappingIssue = { fieldKey: string; code: MappingIssueCode; message: string };

const EXPECTED_TYPE: Record<ContractFileFormat, MappingType> = {
  DOCX: 'PLACEHOLDER',
  PDF_ACROFORM: 'ACROFORM_FIELD',
  PDF_OVERLAY: 'OVERLAY',
};

export function expectedMappingType(format: ContractFileFormat): MappingType {
  return EXPECTED_TYPE[format];
}

/** Vérifie les correspondances d'une version : chemins connus, formats compatibles, cibles valides, clés non ambiguës */
export function validateMappings(mappings: readonly FieldMapping[], fileFormat: ContractFileFormat): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const seen = new Set<string>();
  for (const mapping of mappings) {
    const key = mapping.fieldKey;
    const issue = (code: MappingIssueCode, message: string) => issues.push({ fieldKey: key, code, message });

    if (!FIELD_KEY_PATTERN.test(key)) {
      issue('FIELD_KEY_INVALID', 'Nom de champ invalide (lettres, chiffres, point, tiret et soulignement, 80 caractères maximum).');
      continue;
    }
    if (seen.has(key)) issue('FIELD_KEY_DUPLICATE', 'Ce nom de champ est utilisé plusieurs fois.');
    seen.add(key);

    if (!isKnownFieldPath(mapping.sourcePath)) {
      issue('SOURCE_UNKNOWN', 'Source de données inconnue.');
      continue;
    }
    // Une clé identique à un chemin connu ne peut désigner que ce chemin : {{customer.cin}} ne renvoie jamais autre chose
    if (isKnownFieldPath(key) && key !== mapping.sourcePath) {
      issue('KEY_PATH_CONFLICT', 'Ce nom correspond à une donnée ClickDrive différente de celle choisie.');
    }
    const def = fieldDefinition(mapping.sourcePath)!;
    if (mapping.format !== undefined && (!ALL_FORMATS.includes(mapping.format) || !isFormatAllowed(def.type, mapping.format))) {
      issue('FORMAT_NOT_ALLOWED', `Ce format n’est pas disponible pour « ${def.label} ».`);
    }
    if (mapping.mappingType !== EXPECTED_TYPE[fileFormat]) {
      issue('MAPPING_TYPE_MISMATCH', 'Ce type de correspondance ne convient pas au format du document importé.');
      continue;
    }
    if (mapping.mappingType === 'OVERLAY' && !overlayTargetSchema.safeParse(mapping.target ?? {}).success) {
      issue('TARGET_INVALID', 'Position du champ invalide (page, coordonnées, taille et police).');
    }
    if (mapping.mappingType === 'ACROFORM_FIELD' && !acroTargetSchema.safeParse(mapping.target ?? {}).success) {
      issue('TARGET_INVALID', 'Champ du formulaire PDF manquant.');
    }
  }
  return issues;
}

/* ───────────────────────── Variables d'un texte ───────────────────────── */

export function extractPlaceholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1]))];
}

/**
 * Variables d'un DOCX : celles qui ont une correspondance explicite, celles qui nomment directement un chemin ClickDrive
 * (correspondance implicite, facultative, format par défaut), et les INCONNUES — qui bloquent la finalisation.
 */
export function analyzePlaceholders(placeholders: readonly string[], mappings: readonly FieldMapping[]): { implicit: FieldMapping[]; unknown: string[] } {
  const explicit = new Set(mappings.map((mapping) => mapping.fieldKey));
  const implicit: FieldMapping[] = [];
  const unknown: string[] = [];
  for (const name of placeholders) {
    if (explicit.has(name)) continue;
    if (isKnownFieldPath(name)) implicit.push({ fieldKey: name, sourcePath: name, mappingType: 'PLACEHOLDER', required: false });
    else unknown.push(name);
  }
  return { implicit, unknown };
}

/** Remplace les variables d'un texte (clause…) ; une variable inconnue n'est jamais évaluée, elle est rapportée et laissée vide */
export function renderPlaceholders(text: string, values: Readonly<Record<string, string>>): { text: string; unknown: string[] } {
  const unknown = new Set<string>();
  const rendered = text.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    if (Object.hasOwn(values, name)) return values[name];
    unknown.add(name);
    return '';
  });
  return { text: rendered, unknown: [...unknown] };
}

/* ───────────────────────── Résolution ───────────────────────── */

export type MissingField = { fieldKey: string; sourcePath: string; label: string; required: boolean; reason: 'missing' | 'invalid' };

export type ResolvedFields = {
  /** Valeur finale de chaque champ ; vide quand la donnée manque (jamais inventée) */
  values: Record<string, string>;
  missing: MissingField[];
  missingRequired: MissingField[];
};

export function resolveFields(mappings: readonly FieldMapping[], data: ContractData, locale: Locale): ResolvedFields {
  const values: Record<string, string> = Object.create(null);
  const missing: MissingField[] = [];
  for (const mapping of mappings) {
    const def = fieldDefinition(mapping.sourcePath);
    if (!def) {
      values[mapping.fieldKey] = '';
      missing.push({ fieldKey: mapping.fieldKey, sourcePath: mapping.sourcePath, label: mapping.sourcePath, required: mapping.required, reason: 'invalid' });
      continue;
    }
    const raw = Object.hasOwn(data, mapping.sourcePath) ? data[mapping.sourcePath] : null;
    const format = mapping.format && isFormatAllowed(def.type, mapping.format) ? mapping.format : defaultFormat(def.type);
    const formatted = formatFieldValue(def, raw, format, locale);
    values[mapping.fieldKey] = formatted.text ?? '';
    if (formatted.text === null) {
      missing.push({ fieldKey: mapping.fieldKey, sourcePath: mapping.sourcePath, label: def.label, required: mapping.required, reason: formatted.invalid ? 'invalid' : 'missing' });
    }
  }
  return { values, missing, missingRequired: missing.filter((field) => field.required) };
}
