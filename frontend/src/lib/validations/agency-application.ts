import { z } from 'zod';
import { emailSchema, moroccanPhoneSchema } from '@/lib/validations/auth';

/** Tranches de flotte : bornes sans chevauchement (le libellé est la valeur enregistrée) */
export const FLEET_SIZE_OPTIONS = ['1 à 5 véhicules', '6 à 15 véhicules', '16 à 30 véhicules', 'Plus de 30 véhicules'] as const;
export const DEFAULT_FLEET_SIZE = FLEET_SIZE_OPTIONS[1];

/** Texte sur une ligne : espaces superflus supprimés, aucun retour à la ligne ni caractère de contrôle */
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const singleLine = (label: string, min: number, max: number) =>
  z
    .string({ message: `${label} : champ requis` })
    .transform((value) => value.replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .min(1, `${label} : champ requis`)
        .min(min, `${label} : ${min} caractères minimum`)
        .max(max, `${label} : ${max} caractères maximum`)
        .refine((value) => !CONTROL_CHARS.test(value), `${label} : caractères non autorisés`)
        .refine((value) => /[\p{L}\p{N}]/u.test(value), `${label} : saisie invalide`)
    );

/** Détails propres à l'agence (le reste — responsable, e-mail, téléphone — suit le schéma du contact) */
export const agencyDetailsSchema = z.object({
  agencyName: singleLine('Nom de l’agence', 2, 100),
  address: singleLine('Adresse', 5, 200),
  fleetSize: z.enum(FLEET_SIZE_OPTIONS, { message: 'Taille de flotte : choisissez une tranche' }),
  consent: z.literal(true, { message: 'Veuillez accepter le traitement de vos informations' }),
});

/** Demande d'inscription complète : utilisée par le formulaire et vérifiée à nouveau par l'API */
export const agencyApplicationSchema = agencyDetailsSchema.extend({
  managerName: singleLine('Nom du responsable', 2, 100),
  phone: moroccanPhoneSchema,
  email: emailSchema,
});

export type AgencyApplicationField = keyof z.input<typeof agencyApplicationSchema>;

/** Premier message d'erreur de chaque champ */
export function agencyFieldErrors(error: z.ZodError): Partial<Record<AgencyApplicationField, string>> {
  const out: Partial<Record<AgencyApplicationField, string>> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '') as AgencyApplicationField;
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

/** Message enregistré pour l'équipe : construit côté serveur à partir des valeurs validées */
export function buildAgencyMessage(data: { agencyName: string; managerName: string; address: string; fleetSize: string }): string {
  return `Demande d'inscription d'une agence partenaire.\nAgence : ${data.agencyName}\nResponsable : ${data.managerName}\nAdresse : ${data.address}\nTaille de flotte : ${data.fleetSize}`;
}
