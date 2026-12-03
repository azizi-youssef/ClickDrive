import { z } from 'zod';

/** Langues de l'interface : un modèle de contrat est écrit dans l'une d'elles */
export const CONTRACT_LANGUAGES = ['fr', 'en', 'es', 'de', 'nl', 'ar'] as const;
export const CONTRACT_VEHICLE_TYPES = ['CAR', 'MOTORCYCLE'] as const;

export type ContractLanguage = (typeof CONTRACT_LANGUAGES)[number];
export type ContractVehicleType = (typeof CONTRACT_VEHICLE_TYPES)[number];

export const uuidSchema = z.string().uuid('Identifiant invalide');

/** Champs de texte du formulaire de téléversement (le fichier est validé à part, sur ses octets) */
export const templateCreateFieldsSchema = z.object({
  name: z.string().trim().min(2, 'Le nom doit contenir au moins 2 caractères').max(120, 'Le nom est trop long (120 caractères maximum)'),
  vehicleType: z.enum(CONTRACT_VEHICLE_TYPES, { message: 'Type de véhicule invalide' }),
  language: z.enum(CONTRACT_LANGUAGES, { message: 'Langue invalide' }),
});

export const templateVersionFieldsSchema = z.object({
  changeSummary: z.string().trim().max(500, 'Le résumé est trop long (500 caractères maximum)').optional(),
});

/** Actions sur un modèle ou l'une de ses versions : un schéma par action, aucun champ superflu accepté */
export const templateActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('finalize'), versionId: uuidSchema }).strict(),
  z.object({ action: z.literal('activate'), versionId: uuidSchema }).strict(),
  z.object({ action: z.literal('deactivate') }).strict(),
  z.object({ action: z.literal('archive') }).strict(),
  z.object({ action: z.literal('discard_draft'), versionId: uuidSchema }).strict(),
]);

export type TemplateAction = z.infer<typeof templateActionSchema>;
