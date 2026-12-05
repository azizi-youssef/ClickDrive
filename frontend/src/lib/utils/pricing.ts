import { vehicleTypeOf } from '@/lib/vehicles/kind';

/**
 * Moteur de prix ClickDrive (même calcul côté client et serveur).
 *
 * La plateforme est financée par l'abonnement mensuel des agences : aucune commission ni part
 * plateforme n'est prélevée sur les locations. Le montant d'une location revient entièrement à l'agence.
 * - subtotal = prix journalier × nombre de jours
 * - total = subtotal
 */

export interface BookingPriceCalculation {
  daily_price: number;
  number_of_days: number;
  subtotal: number;
  total: number;
}

export function calculateBookingPrice(daily_price: number, number_of_days: number): BookingPriceCalculation {
  const safeDailyPrice = Math.max(0, Number(daily_price) || 0);
  const safeDays = Math.max(1, Math.round(Number(number_of_days) || 1));
  const subtotal = Math.round(safeDailyPrice * safeDays);

  return {
    daily_price: safeDailyPrice,
    number_of_days: safeDays,
    subtotal,
    total: subtotal,
  };
}

export function calculateRentalDays(startDateStr: string, endDateStr: string): number {
  if (!startDateStr || !endDateStr) return 1;
  const start = new Date(startDateStr);
  const end = new Date(endDateStr);
  const diffTime = end.getTime() - start.getTime();
  const days = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return Math.max(1, days);
}

/* -------------------------------------------------------------------------- */
/* Remises longue durée de l'agence                                           */
/* -------------------------------------------------------------------------- */

/** Palier de remise selon la durée, défini par l'agence (« −10 % dès 7 jours »), une liste pour les voitures et une pour les motos */
export interface DurationDiscount {
  min_days: number;
  percent: number;
}

/** Bornes communes à l'API, à la base (contrainte CHECK) et au formulaire de l'agence */
export const DURATION_DISCOUNT_RULES = { maxTiers: 4, minDays: 2, maxDays: 90, minPercent: 1, maxPercent: 50 } as const;

function isValidTier(value: unknown): value is DurationDiscount {
  if (!value || typeof value !== 'object') return false;
  const { min_days, percent } = value as Record<string, unknown>;
  const R = DURATION_DISCOUNT_RULES;
  return (
    Number.isInteger(min_days) &&
    Number.isInteger(percent) &&
    (min_days as number) >= R.minDays &&
    (min_days as number) <= R.maxDays &&
    (percent as number) >= R.minPercent &&
    (percent as number) <= R.maxPercent
  );
}

/** Paliers valides, triés par durée ; toute entrée hors règles est ignorée (jamais de remise inventée) */
export function normalizeDurationDiscounts(value: unknown): DurationDiscount[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isValidTier)
    .map(({ min_days, percent }) => ({ min_days, percent }))
    .sort((a, b) => a.min_days - b.min_days)
    .slice(0, DURATION_DISCOUNT_RULES.maxTiers);
}

/** Incohérence d'une liste de paliers saisie par l'agence (mêmes règles côté formulaire et API), ou null */
export function durationDiscountsIssue(tiers: readonly DurationDiscount[]): string | null {
  const R = DURATION_DISCOUNT_RULES;
  if (tiers.length > R.maxTiers) return `${R.maxTiers} paliers au maximum.`;
  for (const tier of tiers) {
    if (!Number.isInteger(tier.min_days) || tier.min_days < R.minDays || tier.min_days > R.maxDays) {
      return `Durée d’un palier : de ${R.minDays} à ${R.maxDays} jours.`;
    }
    if (!Number.isInteger(tier.percent) || tier.percent < R.minPercent || tier.percent > R.maxPercent) {
      return `Remise d’un palier : de ${R.minPercent} à ${R.maxPercent} %.`;
    }
  }
  const sorted = [...tiers].sort((a, b) => a.min_days - b.min_days);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.min_days === sorted[i - 1]!.min_days) return 'Deux paliers ont la même durée.';
    if (sorted[i]!.percent <= sorted[i - 1]!.percent) {
      return 'Chaque palier doit offrir une remise plus forte que le palier plus court.';
    }
  }
  return null;
}

/** Palier atteint pour une durée de location (la plus forte remise parmi les seuils atteints), ou null */
export function applicableDurationDiscount(value: unknown, days: number): DurationDiscount | null {
  return normalizeDurationDiscounts(value)
    .filter((tier) => days >= tier.min_days)
    .reduce<DurationDiscount | null>((best, tier) => (!best || tier.percent > best.percent ? tier : best), null);
}

/* -------------------------------------------------------------------------- */
/* Remises : une liste pour les voitures, une pour les motos                  */
/* -------------------------------------------------------------------------- */

/** Paliers de remise d'une agence, tels que lus en base (migration 20261120000100) */
export interface AgencyDurationDiscounts {
  /** Paliers des voitures */
  duration_discounts?: unknown;
  /**
   * Paliers des motos. Absents (base pas encore migrée) : ceux des voitures, qui valaient jusque-là pour toute
   * la flotte. Une liste vide est un choix de l'agence (« aucune remise sur les motos »), jamais un repli.
   */
  motorcycle_duration_discounts?: unknown;
}

/** Paliers qui s'appliquent à un véhicule : ceux des motos pour une moto, ceux des voitures sinon */
export function durationDiscountsFor(
  agency: AgencyDurationDiscounts | null | undefined,
  vehicle: { vehicle_type?: string | null; category?: string | null } | null | undefined
): DurationDiscount[] {
  if (!agency) return [];
  if (vehicleTypeOf(vehicle) === 'MOTORCYCLE') {
    return normalizeDurationDiscounts(agency.motorcycle_duration_discounts ?? agency.duration_discounts);
  }
  return normalizeDurationDiscounts(agency.duration_discounts);
}

/* -------------------------------------------------------------------------- */
/* Tarif appliqué à une location                                              */
/* -------------------------------------------------------------------------- */

/** Tarifs d'un véhicule tels que saisis par l'agence (semaine = 7 jours, mois = 30 jours) */
export interface VehicleRates {
  daily_price: number;
  weekly_price?: number | null;
  monthly_price?: number | null;
  /** Type du véhicule : décide de la liste de remises de l'agence (voitures ou motos) ; à défaut, sa catégorie */
  vehicle_type?: string | null;
  category?: string | null;
  /**
   * Agence du véhicule : ses remises longue durée s'appliquent. Côté serveur, le véhicule et son agence
   * sont relus en base : un client ne peut pas imposer une remise.
   */
  agency?: AgencyDurationDiscounts | null;
}

export type AppliedRate = 'daily' | 'weekly' | 'monthly' | 'duration';

/**
 * Prix par jour appliqué à une location : tarif mois dès 30 jours, tarif semaine dès 7 jours,
 * ramenés à la journée. Un tarif plus cher que le prix par jour est ignoré (jamais au détriment du client).
 * La remise longue durée de l'agence ne se cumule pas : elle n'est retenue que si elle donne un meilleur prix.
 */
function resolveRate(
  rates: VehicleRates,
  days: number
): { rate: number; exactRate: number; applied: AppliedRate; discount?: DurationDiscount } {
  const daily = Math.max(0, Number(rates.daily_price) || 0);
  const weekly = Number(rates.weekly_price) > 0 ? Number(rates.weekly_price) / 7 : null;
  const monthly = Number(rates.monthly_price) > 0 ? Number(rates.monthly_price) / 30 : null;
  let base: { rate: number; exactRate: number; applied: AppliedRate } = { rate: daily, exactRate: daily, applied: 'daily' };
  if (days >= 30 && monthly !== null && monthly < daily) {
    base = { rate: Math.round(monthly * 100) / 100, exactRate: monthly, applied: 'monthly' };
  } else if (days >= 7 && weekly !== null && weekly < daily) {
    base = { rate: Math.round(weekly * 100) / 100, exactRate: weekly, applied: 'weekly' };
  }

  const tier = applicableDurationDiscount(durationDiscountsFor(rates.agency, rates), days);
  if (tier) {
    const exactDiscounted = (daily * (100 - tier.percent)) / 100;
    const discounted = Math.round(exactDiscounted * 100) / 100;
    if (discounted < base.rate) {
      return { rate: discounted, exactRate: exactDiscounted, applied: 'duration', discount: tier };
    }
  }
  return base;
}

export function effectiveDailyRate(
  rates: VehicleRates,
  days: number
): { rate: number; applied: AppliedRate; discount?: DurationDiscount } {
  const { rate, applied, discount } = resolveRate(rates, days);
  return discount ? { rate, applied, discount } : { rate, applied };
}

/**
 * Prix d'une location avec les tarifs semaine et mois du véhicule et les remises longue durée de l'agence
 * (même calcul côté client et serveur). `full_price` : prix sans aucune réduction, pour afficher l'économie.
 */
export function calculateRentalPrice(
  rates: VehicleRates,
  number_of_days: number
): BookingPriceCalculation & { applied_rate: AppliedRate; duration_discount: DurationDiscount | null; full_price: number } {
  const days = Math.max(1, Math.round(Number(number_of_days) || 1));
  const { rate, exactRate, applied, discount } = resolveRate(rates, days);
  const full_price = Math.round(Math.max(0, Number(rates.daily_price) || 0) * days);
  // Calcul du sous-total sur le taux exact non arrondi au centime pour éviter toute dérive sur les longues durées
  const subtotal = Math.round(exactRate * days);
  return {
    daily_price: rate,
    number_of_days: days,
    subtotal,
    total: subtotal,
    applied_rate: applied,
    duration_discount: discount ?? null,
    full_price,
  };
}
