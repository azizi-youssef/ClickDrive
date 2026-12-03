import { z } from 'zod';
import { customizationSchema } from './customization';
import { ALL_FORMATS } from './fields';

/** Corps de l'enregistrement de la configuration d'une version (brouillon) : correspondances, clauses, personnalisation */

const mappingInputSchema = z
  .object({
    fieldKey: z.string().max(80),
    sourcePath: z.string().max(80),
    mappingType: z.enum(['PLACEHOLDER', 'ACROFORM_FIELD', 'OVERLAY']),
    required: z.boolean().default(false),
    format: z.enum(ALL_FORMATS as unknown as [string, ...string[]]).optional(),
    target: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const clauseInputSchema = z
  .object({
    title: z.string().trim().min(1, 'Le titre d’une clause est obligatoire').max(200, 'Titre de clause trop long'),
    content: z.string().min(1, 'Le texte d’une clause est obligatoire').max(20000, 'Texte de clause trop long'),
    enabled: z.boolean().default(true),
    origin: z.enum(['ORIGINAL', 'AGENCY_ADDED']).default('AGENCY_ADDED'),
    /** Le texte d'une clause d'origine a été modifié : exige la confirmation explicite ci-dessous */
    contentModified: z.boolean().default(false),
    confirmModification: z.boolean().default(false),
  })
  .strict();

export const configurationInputSchema = z
  .object({
    mappings: z.array(mappingInputSchema).max(200, 'Trop de champs (200 maximum)'),
    clauses: z.array(clauseInputSchema).max(100, 'Trop de clauses (100 maximum)'),
    customization: customizationSchema,
  })
  .strict();

export type ConfigurationInput = z.infer<typeof configurationInputSchema>;
