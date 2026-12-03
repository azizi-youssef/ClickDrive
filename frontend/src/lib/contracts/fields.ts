/**
 * Registre des champs de données disponibles pour un contrat : la LISTE BLANCHE des chemins sources.
 *
 * Un modèle ne peut référencer que ces chemins. Aucun accès à une propriété arbitraire n'est possible : la résolution se
 * fait par recherche exacte dans une `Map` (jamais par parcours d'objet), donc `__proto__`, `constructor` ou un chemin
 * inventé sont simplement « inconnus ». Les champs sensibles (identité, contact du client) sont signalés pour que les
 * aperçus et journaux ne les affichent jamais en clair.
 */

export type FieldType = 'text' | 'date' | 'currency' | 'number';
export type FieldGroup = 'agency' | 'customer' | 'vehicle' | 'booking';

export type FormatRule = 'text' | 'upper' | 'date_numeric' | 'date_long' | 'currency' | 'number' | 'days';

export type FieldDefinition = {
  path: string;
  group: FieldGroup;
  label: string;
  type: FieldType;
  /** Donnée personnelle du client : masquée dans les aperçus, jamais journalisée */
  sensitive: boolean;
  /** D'où vient la valeur : le contrat ne la fabrique jamais */
  source: 'agency' | 'booking' | 'vehicle' | 'customer_details' | 'derived';
};

const f = (
  path: string,
  group: FieldGroup,
  label: string,
  type: FieldType,
  source: FieldDefinition['source'],
  sensitive = false
): FieldDefinition => ({ path, group, label, type, source, sensitive });

export const CONTRACT_FIELDS: readonly FieldDefinition[] = [
  f('agency.name', 'agency', 'Nom de l’agence', 'text', 'agency'),
  f('agency.address', 'agency', 'Adresse de l’agence', 'text', 'agency'),
  f('agency.phone', 'agency', 'Téléphone de l’agence', 'text', 'agency'),
  f('agency.email', 'agency', 'E-mail de l’agence', 'text', 'agency'),
  // Saisie par l'agence dans la personnalisation du modèle (RC, ICE, patente…) : ClickDrive ne la devine pas
  f('agency.legal_information', 'agency', 'Mentions légales de l’agence', 'text', 'agency'),

  f('customer.full_name', 'customer', 'Nom complet du locataire', 'text', 'booking', true),
  f('customer.cin', 'customer', 'N° de CIN', 'text', 'booking', true),
  f('customer.passport_number', 'customer', 'N° de passeport', 'text', 'customer_details', true),
  f('customer.address', 'customer', 'Adresse du locataire', 'text', 'customer_details', true),
  f('customer.phone', 'customer', 'Téléphone du locataire', 'text', 'booking', true),
  f('customer.email', 'customer', 'E-mail du locataire', 'text', 'booking', true),
  f('customer.birth_date', 'customer', 'Date de naissance', 'date', 'booking', true),
  f('customer.country', 'customer', 'Pays du locataire', 'text', 'booking', true),
  f('customer.license_number', 'customer', 'N° de permis de conduire', 'text', 'booking', true),
  f('customer.license_issue_date', 'customer', 'Date de délivrance du permis', 'date', 'customer_details', true),
  f('customer.license_expiry_date', 'customer', 'Date d’expiration du permis', 'date', 'booking', true),
  f('customer.license_category', 'customer', 'Catégorie du permis', 'text', 'customer_details', true),

  f('vehicle.brand', 'vehicle', 'Marque', 'text', 'vehicle'),
  f('vehicle.model', 'vehicle', 'Modèle', 'text', 'vehicle'),
  f('vehicle.year', 'vehicle', 'Année', 'number', 'vehicle'),
  f('vehicle.registration', 'vehicle', 'Immatriculation', 'text', 'vehicle'),
  f('vehicle.type', 'vehicle', 'Type de véhicule', 'text', 'vehicle'),
  f('vehicle.fuel_type', 'vehicle', 'Carburant (type)', 'text', 'vehicle'),

  f('booking.reference', 'booking', 'Référence de la réservation', 'text', 'booking'),
  f('booking.start_date', 'booking', 'Date de départ', 'date', 'booking'),
  f('booking.end_date', 'booking', 'Date de retour', 'date', 'booking'),
  f('booking.pickup_time', 'booking', 'Heure de remise', 'text', 'booking'),
  f('booking.return_time', 'booking', 'Heure de restitution', 'text', 'booking'),
  f('booking.pickup_location', 'booking', 'Lieu de remise', 'text', 'booking'),
  f('booking.return_location', 'booking', 'Lieu de restitution', 'text', 'booking'),
  f('booking.duration', 'booking', 'Durée (jours)', 'number', 'derived'),
  f('booking.daily_price', 'booking', 'Prix par jour', 'currency', 'booking'),
  f('booking.total_price', 'booking', 'Prix total', 'currency', 'booking'),
  f('booking.deposit', 'booking', 'Caution', 'currency', 'booking'),
  // Date du jour (Maroc) au moment de l'aperçu ou de la génération : jamais saisie, figée dans l'instantané du contrat
  f('booking.contract_date', 'booking', 'Date d’établissement du contrat', 'date', 'derived'),
];

const BY_PATH: ReadonlyMap<string, FieldDefinition> = new Map(CONTRACT_FIELDS.map((field) => [field.path, field]));

export function isKnownFieldPath(path: unknown): path is string {
  return typeof path === 'string' && BY_PATH.has(path);
}

export function fieldDefinition(path: string): FieldDefinition | undefined {
  return BY_PATH.get(path);
}

/** Formats autorisés selon le type du champ ; le premier est le format par défaut */
export const FORMATS_BY_TYPE: Record<FieldType, readonly FormatRule[]> = {
  text: ['text', 'upper'],
  date: ['date_numeric', 'date_long'],
  currency: ['currency', 'number'],
  number: ['number', 'days'],
};

export function defaultFormat(type: FieldType): FormatRule {
  return FORMATS_BY_TYPE[type][0];
}

export function isFormatAllowed(type: FieldType, format: FormatRule): boolean {
  return FORMATS_BY_TYPE[type].includes(format);
}

export const ALL_FORMATS: readonly FormatRule[] = ['text', 'upper', 'date_numeric', 'date_long', 'currency', 'number', 'days'];
