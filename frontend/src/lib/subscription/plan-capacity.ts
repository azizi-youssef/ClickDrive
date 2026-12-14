/**
 * Capacité d'une formule d'abonnement : le quota vaut SÉPARÉMENT pour les voitures et pour les motos.
 * Starter (15) = jusqu'à 15 voitures ET jusqu'à 15 motos ; une flotte pleine de voitures n'empêche pas d'ajouter
 * des motos (trigger SQL enforce_vehicle_capacity, migration 20261216000100).
 */
export const PER_TYPE_NOTE = 'quota séparé pour les voitures et pour les motos';

type PlanBounds = { min_vehicles: number; max_vehicles: number | null };

/** « De 5 à 15 véhicules » · « 36 véhicules et plus » (capacité illimitée) : bornes par type */
export function planRangeLabel(plan: PlanBounds): string {
  return plan.max_vehicles === null ? `${plan.min_vehicles} véhicules et plus` : `De ${plan.min_vehicles} à ${plan.max_vehicles} véhicules`;
}

/** « De 5 à 15 véhicules par type » */
export function planRangeWithScope(plan: PlanBounds): string {
  return `${planRangeLabel(plan)} par type`;
}

/** « Maximum 15 voitures et 15 motos » · « Véhicules illimités » */
export function planMaxLabel(plan: Pick<PlanBounds, 'max_vehicles'>): string {
  return plan.max_vehicles === null ? 'Véhicules illimités' : `Maximum ${plan.max_vehicles} voitures et ${plan.max_vehicles} motos`;
}

/**
 * Les lignes d'équipements stockées en base citent des nombres figés (« De 16 à 25 véhicules actifs au catalogue »)
 * qui divergent dès que l'administrateur modifie une capacité : on les recalcule depuis les bornes réelles.
 */
export function withCapacityFeatures(features: string[], plan: PlanBounds): string[] {
  return features.map((feature) => {
    if (/véhicules actifs (au catalogue|\()/i.test(feature)) {
      return plan.max_vehicles === null
        ? 'Voitures et motos actives illimitées'
        : `Jusqu’à ${plan.max_vehicles} voitures et ${plan.max_vehicles} motos actives`;
    }
    if (/^Au-delà de \d+ véhicules/i.test(feature) && plan.max_vehicles !== null) {
      return `Au-delà de ${plan.max_vehicles} voitures ou motos : limite sur mesure sur devis`;
    }
    return feature;
  });
}
