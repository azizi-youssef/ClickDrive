import { moroccoToday } from '@/lib/date/morocco';
import type { ContractData } from './engine';
import type { CustomizationConfig } from './customization';
import { isKnownFieldPath } from './fields';

/**
 * Construit les données d'un contrat à partir de sources DE CONFIANCE relues en base par le serveur
 * (jamais depuis le navigateur) : agence, réservation, véhicule, informations client complémentaires.
 *
 * Aucune donnée n'est inventée : une source absente donne `null`. Seuls les champs du registre sont produits, ce qui borne
 * l'exposition des données personnelles à ce qu'un modèle peut demander.
 */

export type AgencySource = { name?: string | null; address?: string | null; phone?: string | null; email?: string | null };

export type BookingSource = {
  reference?: string | null;
  booking_ref?: string | null;
  customer_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  cin?: string | null;
  birth_date?: string | null;
  customer_country?: string | null;
  license_number?: string | null;
  license_expiry?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  pickup_time?: string | null;
  dropoff_time?: string | null;
  pickup_location?: string | null;
  dropoff_location?: string | null;
  total_days?: number | string | null;
  daily_price?: number | string | null;
  total_price?: number | string | null;
  deposit_amount?: number | string | null;
};

export type VehicleSource = {
  brand?: string | null;
  model?: string | null;
  year?: number | string | null;
  license_plate?: string | null;
  vehicle_type?: string | null;
  fuel?: string | null;
};

export type CustomerDetailsSource = {
  passport_number?: string | null;
  customer_address?: string | null;
  license_issue_date?: string | null;
  license_category?: string | null;
} | null;

const VEHICLE_TYPE_LABELS: Record<string, string> = { CAR: 'Voiture', MOTORCYCLE: 'Moto' };
const FUEL_LABELS: Record<string, string> = { DIESEL: 'Diesel', GASOLINE: 'Essence', HYBRID: 'Hybride', ELECTRIC: 'Électrique' };

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function amount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function buildContractData(input: {
  agency: AgencySource;
  booking: BookingSource;
  vehicle: VehicleSource;
  details: CustomerDetailsSource;
  customization?: Pick<CustomizationConfig, 'agencyInfo'>;
  /** Date d'établissement AAAA-MM-JJ (par défaut : aujourd'hui à Casablanca) */
  today?: string;
}): ContractData {
  const { agency, booking, vehicle, details } = input;
  const override = input.customization?.agencyInfo ?? {};
  const first = text(booking.first_name);
  const last = text(booking.last_name);
  const fullName = first && last ? `${first} ${last}` : text(booking.customer_name);

  const raw: Record<string, string | number | null> = {
    // Les coordonnées saisies pour ce modèle priment sur le profil de l'agence ; absentes ou vides, le profil de l'agence s'applique
    'agency.name': text(override.name) ?? text(agency.name),
    'agency.address': text(override.address) ?? text(agency.address),
    'agency.phone': text(override.phone) ?? text(agency.phone),
    'agency.email': text(override.email) ?? text(agency.email),
    'agency.legal_information': text(override.legalInformation),

    'customer.full_name': fullName,
    'customer.cin': text(booking.cin),
    'customer.passport_number': text(details?.passport_number),
    'customer.address': text(details?.customer_address),
    'customer.phone': text(booking.customer_phone),
    'customer.email': text(booking.customer_email),
    'customer.birth_date': text(booking.birth_date),
    'customer.country': text(booking.customer_country),
    'customer.license_number': text(booking.license_number),
    'customer.license_issue_date': text(details?.license_issue_date),
    'customer.license_expiry_date': text(booking.license_expiry),
    'customer.license_category': text(details?.license_category),

    'vehicle.brand': text(vehicle.brand),
    'vehicle.model': text(vehicle.model),
    'vehicle.year': amount(vehicle.year),
    'vehicle.registration': text(vehicle.license_plate),
    'vehicle.type': VEHICLE_TYPE_LABELS[String(vehicle.vehicle_type)] ?? null,
    'vehicle.fuel_type': FUEL_LABELS[String(vehicle.fuel)] ?? null,

    'booking.reference': text(booking.reference) ?? text(booking.booking_ref),
    'booking.start_date': text(booking.start_date),
    'booking.end_date': text(booking.end_date),
    'booking.pickup_time': text(booking.pickup_time),
    'booking.return_time': text(booking.dropoff_time),
    'booking.pickup_location': text(booking.pickup_location),
    'booking.return_location': text(booking.dropoff_location),
    'booking.duration': amount(booking.total_days),
    'booking.daily_price': amount(booking.daily_price),
    'booking.total_price': amount(booking.total_price),
    'booking.deposit': amount(booking.deposit_amount),
    'booking.contract_date': input.today ?? moroccoToday(),
  };

  // Garde-fou : seules les clés du registre sortent d'ici
  const data: Record<string, string | number | null> = {};
  for (const [path, value] of Object.entries(raw)) {
    if (isKnownFieldPath(path)) data[path] = value;
  }
  return data;
}
