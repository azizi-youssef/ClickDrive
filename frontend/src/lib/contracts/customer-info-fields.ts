import { DRIVING_LICENSE_REGEX, IDENTITY_DOCUMENT_REGEX } from '@/lib/validations/customer';
import { isValidDateOnly } from '@/lib/utils/date-only';
import { sanitizeText } from './engine';

/**
 * Informations que le client (ou l'agence à sa place) peut compléter pour un contrat, et leur validation.
 *
 * Liste FERMÉE : seuls ces champs sont collectés, et seulement ceux que le contrat exige ET qui manquent. Le nom, le téléphone,
 * l'e-mail, les données de l'agence, du véhicule et de la réservation ne se saisissent jamais ici. Aucune pièce d'identité n'est
 * demandée en image : uniquement des valeurs saisies.
 */

export type CollectibleKind = 'text' | 'date';

export type CollectibleField = {
  path: string;
  kind: CollectibleKind;
  /** Où la valeur est rangée : informations du contrat (une ligne par réservation) ou colonne vide de la réservation */
  target: 'details' | 'booking';
  /** Clé dans la fonction SQL de saisie */
  key: string;
  maxLength: number;
  autoComplete?: string;
};

export const COLLECTIBLE_FIELDS: readonly CollectibleField[] = [
  { path: 'customer.passport_number', kind: 'text', target: 'details', key: 'passport_number', maxLength: 20 },
  { path: 'customer.address', kind: 'text', target: 'details', key: 'customer_address', maxLength: 300, autoComplete: 'street-address' },
  { path: 'customer.license_issue_date', kind: 'date', target: 'details', key: 'license_issue_date', maxLength: 10 },
  { path: 'customer.license_category', kind: 'text', target: 'details', key: 'license_category', maxLength: 20 },
  { path: 'customer.cin', kind: 'text', target: 'booking', key: 'cin', maxLength: 12 },
  { path: 'customer.license_number', kind: 'text', target: 'booking', key: 'license_number', maxLength: 20 },
  { path: 'customer.birth_date', kind: 'date', target: 'booking', key: 'birth_date', maxLength: 10, autoComplete: 'bday' },
  { path: 'customer.license_expiry_date', kind: 'date', target: 'booking', key: 'license_expiry', maxLength: 10 },
  { path: 'customer.country', kind: 'text', target: 'booking', key: 'customer_country', maxLength: 60, autoComplete: 'country-name' },
];

const BY_PATH: ReadonlyMap<string, CollectibleField> = new Map(COLLECTIBLE_FIELDS.map((field) => [field.path, field]));

export function collectibleField(path: string): CollectibleField | undefined {
  return BY_PATH.get(path);
}

export type FieldErrorCode = 'REQUIRED' | 'INVALID' | 'FUTURE_DATE' | 'TOO_OLD' | 'UNDERAGE' | 'LICENSE_EXPIRES_BEFORE_RETURN';

export type ValidationContext = {
  /** Date du jour, AAAA-MM-JJ (UTC) */
  today: string;
  /** Date de restitution de la location, pour contrôler la validité du permis */
  rentalEnd: string | null;
};

export type FieldValidation = { ok: true; value: string } | { ok: false; code: FieldErrorCode };

function addYears(date: string, years: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year + years, month - 1, day));
  // 29 février → 1er mars d'une année non bissextile : on recule au 28 février pour ne jamais dépasser la date voulue
  if (shifted.getUTCMonth() !== month - 1) shifted.setUTCDate(0);
  return shifted.toISOString().slice(0, 10);
}

/** Valide et normalise une saisie. Retourne la valeur à enregistrer, ou un code d'erreur (message affiché selon la langue) */
export function validateCollectible(path: string, raw: unknown, context: ValidationContext): FieldValidation {
  const field = BY_PATH.get(path);
  if (!field || typeof raw !== 'string') return { ok: false, code: 'INVALID' };
  const text = sanitizeText(raw);
  if (text === '') return { ok: false, code: 'REQUIRED' };
  if (text.length > field.maxLength + 20) return { ok: false, code: 'INVALID' };

  switch (path) {
    case 'customer.passport_number': {
      const value = text.replace(/\s+/g, '').toUpperCase();
      return /^[A-Z0-9]{5,20}$/.test(value) ? { ok: true, value } : { ok: false, code: 'INVALID' };
    }
    case 'customer.cin': {
      const value = text.replace(/\s+/g, '').toUpperCase();
      return IDENTITY_DOCUMENT_REGEX.test(value) ? { ok: true, value } : { ok: false, code: 'INVALID' };
    }
    case 'customer.license_number': {
      const value = text.replace(/\s+/g, '').toUpperCase();
      return DRIVING_LICENSE_REGEX.test(value) ? { ok: true, value } : { ok: false, code: 'INVALID' };
    }
    case 'customer.license_category': {
      const value = text.toUpperCase();
      return /^[A-Z0-9][A-Z0-9+ /-]{0,19}$/.test(value) ? { ok: true, value } : { ok: false, code: 'INVALID' };
    }
    case 'customer.address':
      return text.length >= 5 && text.length <= 300 ? { ok: true, value: text } : { ok: false, code: 'INVALID' };
    case 'customer.country':
      return /^[\p{L}][\p{L} '’.-]{1,59}$/u.test(text) ? { ok: true, value: text } : { ok: false, code: 'INVALID' };
    case 'customer.license_issue_date': {
      if (!isValidDateOnly(text)) return { ok: false, code: 'INVALID' };
      if (text > context.today) return { ok: false, code: 'FUTURE_DATE' };
      return text >= '1950-01-01' ? { ok: true, value: text } : { ok: false, code: 'TOO_OLD' };
    }
    case 'customer.birth_date': {
      if (!isValidDateOnly(text)) return { ok: false, code: 'INVALID' };
      if (text > addYears(context.today, -18)) return { ok: false, code: 'UNDERAGE' };
      return text >= addYears(context.today, -100) ? { ok: true, value: text } : { ok: false, code: 'TOO_OLD' };
    }
    case 'customer.license_expiry_date': {
      if (!isValidDateOnly(text)) return { ok: false, code: 'INVALID' };
      // Le permis doit être valide jusqu'à la restitution du véhicule
      if (text < (context.rentalEnd ?? context.today)) return { ok: false, code: 'LICENSE_EXPIRES_BEFORE_RETURN' };
      return text <= addYears(context.today, 50) ? { ok: true, value: text } : { ok: false, code: 'INVALID' };
    }
    default:
      return { ok: false, code: 'INVALID' };
  }
}
