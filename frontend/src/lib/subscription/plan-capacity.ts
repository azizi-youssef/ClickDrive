/**
 * Capacité d'une formule d'abonnement : un seul plafond pour toute la flotte de l'agence.
 * Voitures et motos se cumulent (une moto compte comme un véhicule, comme dans le trigger SQL
 * enforce_vehicle_capacity) : « De 5 à 15 véhicules » signifie 15 véhicules au maximum, tous types confondus.
 */
export const VEHICLE_SCOPE = 'voitures et motos confondues';

type PlanBounds = { min_vehicles: number; max_vehicles: number | null };

/** « De 5 à 15 véhicules » · « 36 véhicules et plus » (capacité illimitée) */
export function planRangeLabel(plan: PlanBounds): string {
  return plan.max_vehicles === null ? `${plan.min_vehicles} véhicules et plus` : `De ${plan.min_vehicles} à ${plan.max_vehicles} véhicules`;
}

/** « De 5 à 15 véhicules (voitures et motos confondues) » */
export function planRangeWithScope(plan: PlanBounds): string {
  return `${planRangeLabel(plan)} (${VEHICLE_SCOPE})`;
}

/** « Maximum 15 véhicules, voitures et motos confondues » · « Véhicules illimités » */
export function planMaxLabel(plan: Pick<PlanBounds, 'max_vehicles'>): string {
  return plan.max_vehicles === null ? 'Véhicules illimités' : `Maximum ${plan.max_vehicles} véhicules, ${VEHICLE_SCOPE}`;
}

/**
 * Les lignes d'équipements stockées en base citent des nombres figés (« De 16 à 25 véhicules actifs au catalogue »)
 * qui divergent dès que l'administrateur modifie une capacité : on les recalcule depuis les bornes réelles.
 */
export function withCapacityFeatures(features: string[], plan: PlanBounds): string[] {
  return features.map((feature) => {
    if (/véhicules actifs au catalogue/i.test(feature)) {
      return plan.max_vehicles === null
        ? `Véhicules actifs illimités (${VEHICLE_SCOPE})`
        : `Maximum ${plan.max_vehicles} véhicules actifs (${VEHICLE_SCOPE})`;
    }
    if (/^Au-delà de \d+ véhicules/i.test(feature) && plan.max_vehicles !== null) {
      return `Au-delà de ${plan.max_vehicles} véhicules : limite sur mesure sur devis`;
    }
    return feature;
  });
}
