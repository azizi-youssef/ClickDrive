import { logger } from '@/lib/observability/logger';
import type { SearchPreload } from './SearchClient';
import { agenciesService } from '@/lib/services/agencies.service';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { getPublicCatalog, getPublicVehicles } from '@/lib/services/public-catalog.service';
import { toPublicAgencies } from '@/lib/agencies/public';
import { toPublicVehicles } from '@/lib/vehicles/public';
import { formatLocalDate, getEffectiveRentalDates, isValidDateOnly } from '@/lib/utils/date-only';

export type CatalogSearchParams = Record<string, string | string[] | undefined>;

export const single = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

/**
 * Préchargement serveur du catalogue (voitures et motos), avec les mêmes règles que GET /api/vehicles :
 * période validée, disponibilité calculée en base. En cas d'échec, le client charge lui-même.
 */
export async function loadCatalogPreload(params: CatalogSearchParams, logLabel: string): Promise<SearchPreload | null> {
  const startDate = single(params.startDate);
  const endDate = single(params.endDate);
  try {
    const period =
      startDate && endDate ? getEffectiveRentalDates(startDate, endDate, formatLocalDate(new Date())) : { startDate: '', endDate: '' };
    const hasPeriod =
      isValidDateOnly(period.startDate) && isValidDateOnly(period.endDate) && period.startDate < period.endDate;

    // Catalogue public en cache : sans dates, aucune lecture en base ; avec dates, une seule (disponibilité).
    // Cache illisible : lecture directe, comme avant.
    const filters = hasPeriod ? { startDate: period.startDate, endDate: period.endDate } : undefined;
    const [cachedVehicles, catalog] = await Promise.all([getPublicVehicles(filters), getPublicCatalog()]);
    const [vehicles, agencies] =
      cachedVehicles && catalog
        ? [cachedVehicles, catalog.agencies]
        : await Promise.all([vehiclesService.getVehicles(filters), agenciesService.getAgencies(true)]);
    return JSON.parse(
      JSON.stringify({ vehicles: toPublicVehicles(vehicles), agencies: toPublicAgencies(agencies), period: hasPeriod ? period : { startDate: '', endDate: '' } })
    );
  } catch (error) {
    logger.error('search.preload_failed', { label: logLabel, error });
    return null;
  }
}

/** Conserve les paramètres de recherche (dates, lieu, catégorie…) lors d'une redirection entre catalogues */
export function catalogQuery(params: CatalogSearchParams, omit: string[] = []): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (omit.includes(key) || typeof value !== 'string' || !value) continue;
    query.set(key, value);
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}
