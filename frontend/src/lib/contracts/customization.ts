import { z } from 'zod';
import { FIELD_KEY_PATTERN, sanitizeText, type FieldMapping } from './engine';

/**
 * Personnalisation d'une version de modèle (colonne `customization_config`).
 *
 * Niveau 1 (de base) : identité de l'agence pour ce modèle (nom, adresse, contacts, mentions légales), logo.
 * Niveau 2 (avancé) : visibilité et caractère obligatoire des champs, sections facultatives, zones de signature,
 * informations supplémentaires. Les clauses sont dans la table `contract_clauses`.
 *
 * Les textes sont assainis à l'enregistrement ; la personnalisation ne modifie JAMAIS le document d'origine, qui reste
 * immuable : elle décrit seulement ce que ClickDrive ajoute ou renseigne lors de la génération.
 */

export const CUSTOMIZATION_SCHEMA_VERSION = 1;

/** Texte sur plusieurs lignes (mentions légales) : retours à la ligne conservés, le reste assaini comme un texte ordinaire */
export function sanitizeMultiline(value: string, max: number): string {
  return value
    .split(/\r?\n/)
    .map((line) => sanitizeText(line))
    .filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== ''))
    .join('\n')
    .trim()
    .slice(0, max);
}

/**
 * Texte d'une clause : mêmes protections que `sanitizeMultiline` (contrôles, surcharges bidirectionnelles, accolades isolées),
 * mais les variables bien formées {{nom}} sont CONSERVÉES (normalisées sans espaces) : elles sont validées contre la liste
 * blanche à l'enregistrement, puis remplacées à la génération.
 */
export function sanitizeClauseContent(value: string, max: number): string {
  const clean = (fragment: string) =>
    fragment
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
      .replace(/[‪-‮⁦-⁩]/g, '')
      .replace(/[{}]/g, '')
      .replace(/[ \t]+/g, ' ');
  const lines = value.split(/\r?\n/).map((line) =>
    line
      .split(/(\{\{\s*[A-Za-z0-9_.-]{1,80}\s*\}\})/)
      .map((part, index) => (index % 2 === 1 ? `{{${part.replace(/[{}\s]/g, '')}}}` : clean(part)))
      .join('')
      .trim()
  );
  return lines
    .filter((line, index) => line !== '' || (index > 0 && lines[index - 1] !== ''))
    .join('\n')
    .trim()
    .slice(0, max);
}

const shortText = (max: number) => z.string().max(max * 2).transform((value) => sanitizeText(value).slice(0, max));
const optionalText = (max: number) => shortText(max).optional();

const key = z.string().regex(FIELD_KEY_PATTERN, 'Identifiant invalide');

export const customizationSchema = z
  .object({
    schemaVersion: z.literal(CUSTOMIZATION_SCHEMA_VERSION).default(CUSTOMIZATION_SCHEMA_VERSION),
    /** Remplace, pour ce modèle seulement, les coordonnées du profil de l'agence */
    agencyInfo: z
      .object({
        name: optionalText(120),
        address: optionalText(300),
        phone: optionalText(30),
        email: z
          .string()
          .max(254)
          .transform((value) => sanitizeText(value).slice(0, 254))
          .pipe(z.union([z.literal(''), z.string().email('Adresse e-mail invalide')]))
          .optional(),
        legalInformation: z
          .string()
          .max(2000)
          .transform((value) => sanitizeMultiline(value, 1000))
          .optional(),
      })
      .strict()
      .default({}),
    logo: z.object({ include: z.boolean() }).strict().default({ include: false }),
    /** Niveau 2 : champ masqué = jamais écrit ni exigé ; champ obligatoire = bloque la génération s'il manque */
    fields: z
      .record(key, z.object({ visible: z.boolean().default(true), required: z.boolean().default(false) }).strict())
      .refine((value) => Object.keys(value).length <= 200, 'Trop de champs configurés')
      .default({}),
    optionalSections: z
      .array(z.object({ key, title: shortText(120).pipe(z.string().min(1)), enabled: z.boolean() }).strict())
      .max(30)
      .default([]),
    signatureZones: z
      .array(
        z
          .object({
            id: key,
            label: shortText(80).pipe(z.string().min(1)),
            page: z.number().int().min(1).max(50),
            x: z.number().min(0).max(2000),
            y: z.number().min(0).max(2000),
            width: z.number().min(20).max(2000),
            height: z.number().min(10).max(2000),
          })
          .strict()
      )
      .max(10)
      .default([]),
    additionalInfo: z
      .array(z.object({ key, label: shortText(80).pipe(z.string().min(1)), value: shortText(500) }).strict())
      .max(30)
      .default([]),
  })
  .strict();

export type CustomizationConfig = z.infer<typeof customizationSchema>;

export function emptyCustomization(): CustomizationConfig {
  return customizationSchema.parse({});
}

/** Lit une configuration stockée ; une valeur illisible redevient une configuration vide (jamais d'erreur à l'affichage) */
export function readCustomization(value: unknown): CustomizationConfig {
  const parsed = customizationSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : emptyCustomization();
}

/**
 * Applique la personnalisation aux correspondances : un champ masqué disparaît (et n'est jamais obligatoire),
 * un champ marqué obligatoire le devient. Les correspondances d'origine ne sont pas modifiées.
 */
export function applyFieldCustomization(mappings: readonly FieldMapping[], customization: CustomizationConfig): FieldMapping[] {
  const result: FieldMapping[] = [];
  for (const mapping of mappings) {
    const setting = Object.hasOwn(customization.fields, mapping.fieldKey) ? customization.fields[mapping.fieldKey] : undefined;
    if (setting && !setting.visible) continue;
    result.push(setting?.required ? { ...mapping, required: true } : mapping);
  }
  return result;
}

/** Réglages de champs qui ne correspondent à aucune correspondance de la version : à signaler, jamais ignorés en silence */
export function orphanFieldSettings(mappings: readonly FieldMapping[], implicitKeys: readonly string[], customization: CustomizationConfig): string[] {
  const known = new Set([...mappings.map((mapping) => mapping.fieldKey), ...implicitKeys]);
  return Object.keys(customization.fields).filter((fieldKey) => !known.has(fieldKey));
}
