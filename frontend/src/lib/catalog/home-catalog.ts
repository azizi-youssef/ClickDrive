import type { Agency, Vehicle } from '@/types';

/**
 * Données de l'accueil : seuls les champs que la page affiche (cartes véhicules, explorateur de styles,
 * filtres, tri) sont envoyés au navigateur. Le catalogue complet pèse ~50 Ko dans la page
 * (bannières, adresses, équipements, conditions, horodatages…) ; cette projection en retire l'essentiel.
 *
 * Toute nouvelle lecture d'un champ véhicule dans HomeClient, VehicleCard ou StyleExplorer
 * (ou dans les utilitaires qu'ils appellent : pricing, kind, promotion) doit être ajoutée ici.
 */
export const HOME_VEHICLE_FIELDS = [
  'id',
  'agency_id',
  'slug',
  'brand',
  'model',
  'year',
  'vehicle_type',
  'category',
  'transmission',
  'fuel',
  'seats',
  'daily_price',
  'weekly_price',
  'monthly_price',
  'deposit',
  'status',
  'available_from',
  'images',
  'engine_cc',
  'license_required',
] as const satisfies readonly (keyof Vehicle)[];

/** Agence d'un véhicule : logo, nom, note, ville et remises longue durée (prix estimé sur la carte) */
export const HOME_AGENCY_FIELDS = [
  'id',
  'name',
  'slug',
  'logo_url',
  'verified',
  'rating',
  'review_count',
  'city',
  'duration_discounts',
  'motorcycle_duration_discounts',
] as const satisfies readonly (keyof Agency)[];

function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

/**
 * Véhicule réduit aux champs de l'accueil. Le type reste `Vehicle` pour les composants partagés
 * (VehicleCard) : les champs retirés ne sont lus par aucun d'eux sur cette page, et le
 * rafraîchissement périodique remplace ces objets par les véhicules complets de /api/vehicles.
 */
export function toHomeVehicle(vehicle: Vehicle): Vehicle {
  const projected = pick(vehicle, HOME_VEHICLE_FIELDS) as Vehicle;
  if (vehicle.agency) projected.agency = pick(vehicle.agency, HOME_AGENCY_FIELDS) as Agency;
  return projected;
}

export function toHomeVehicles(vehicles: Vehicle[]): Vehicle[] {
  return vehicles.map(toHomeVehicle);
}
