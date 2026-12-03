/**
 * Noms courants de variables dans les contrats existants → champ ClickDrive équivalent. Sert uniquement de SUGGESTION
 * dans l'éditeur : l'agence confirme l'association, rien n'est relié automatiquement.
 * Une variable sans équivalent (relevé du compteur, niveau de carburant, notes…) n'a volontairement pas de suggestion :
 * ClickDrive ne détient pas cette donnée et ne l'invente jamais.
 */
export const FIELD_ALIASES: Readonly<Record<string, string>> = {
  'booking.daily_rate': 'booking.daily_price',
  'booking.deposit_amount': 'booking.deposit',
  'booking.duration_days': 'booking.duration',
  'booking.start_time': 'booking.pickup_time',
  'booking.end_time': 'booking.return_time',
  'booking.total_amount': 'booking.total_price',
  'vehicle.make': 'vehicle.brand',
  'vehicle.registration_number': 'vehicle.registration',
  'vehicle.plate': 'vehicle.registration',
  'customer.driving_license_number': 'customer.license_number',
  'customer.driving_license_expiry': 'customer.license_expiry_date',
  'customer.driving_license_category': 'customer.license_category',
  'customer.identity_number': 'customer.cin',
  'customer.name': 'customer.full_name',
  'customer.id_number': 'customer.cin',
};

export function suggestFieldPath(variable: string): string | null {
  return Object.hasOwn(FIELD_ALIASES, variable) ? FIELD_ALIASES[variable] : null;
}
