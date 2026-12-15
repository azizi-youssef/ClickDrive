
import { getMeetingPoint } from '@/lib/constants/meetingPoints';

export type DeliveryType = 'AGENCY_PICKUP' | 'AIRPORT' | 'HOTEL' | 'ADDRESS';

export type StepNumber = 1 | 2 | 3 | 4;

export type FieldErrors = Partial<Record<
  | 'firstName' | 'lastName' | 'cin' | 'email' | 'phone' | 'birthDate' | 'licenseNumber' | 'licenseExpiry'
  | 'startDate' | 'endDate' | 'pickupTime' | 'consent',
  string
>>;

/** Libellés traduits : t.booking.modal.steps */
export const STEPS: { num: StepNumber; key: 'contact' | 'rental' | 'options' | 'review' }[] = [
  { num: 1, key: 'contact' },
  { num: 2, key: 'rental' },
  { num: 3, key: 'options' },
  { num: 4, key: 'review' },
];

/** Valeurs envoyées au serveur (françaises) ; libellés traduits : t.booking.countries */
export const COUNTRIES = ['Maroc', 'France', 'Espagne', 'Belgique', 'Pays-Bas', 'Allemagne', 'Autre'];

/** Libellés traduits : t.booking.delivery */
export const DELIVERY_OPTIONS: DeliveryType[] = ['AIRPORT', 'AGENCY_PICKUP', 'HOTEL', 'ADDRESS'];

/** Aligne un lieu saisi ailleurs (ex. « Aeroport … ») sur le point de rendez-vous officiel correspondant. */
export function toMeetingPointName(location?: string): string | undefined {
  if (!location) return undefined;
  const point = getMeetingPoint(location);
  return point.id === 'custom-location' ? location : point.name;
}

export function deliveryTypeFor(location: string): DeliveryType {
  const type = getMeetingPoint(location).type;
  return type === 'AIRPORT' ? 'AIRPORT' : type === 'AGENCY' ? 'AGENCY_PICKUP' : 'ADDRESS';
}

/** Masque un numéro d'identité dans le récapitulatif (ex. S1•••56). */
export function maskId(value: string): string {
  const v = value.trim();
  if (v.length <= 4) return v;
  return `${v.slice(0, 2)}${'•'.repeat(Math.max(3, v.length - 4))}${v.slice(-2)}`;
}

export function ageOn(birthDate: string, onDate: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [ty, tm, td] = onDate.split('-').map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}
