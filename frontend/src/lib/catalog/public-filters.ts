import type { SearchFilters, Vehicle } from '@/types';

/** Filtres du catalogue applicables en mémoire (les dates passent par la disponibilité en base, jamais ici) */
export type CatalogFilters = Pick<
  SearchFilters,
  'agencyId' | 'category' | 'brand' | 'transmission' | 'fuel' | 'minPrice' | 'maxPrice' | 'sortBy'
>;

/**
 * Filtre et trie la liste publique des véhicules (catalogue en cache) avec les mêmes règles que
 * VehiclesService.getVehicles côté base : catégorie et marque sans tenir compte de la casse, boîte et
 * carburant exacts, bornes de prix ignorées quand elles valent 0, tri par prix ou ordre du catalogue
 * (mis en avant, puis récents : déjà celui de la liste en entrée).
 *
 * Un joker (« % », « _ ») saisi dans la catégorie ou la marque n'est plus un motif : texte exact.
 */
export function filterCatalogVehicles(vehicles: readonly Vehicle[], filters: CatalogFilters = {}): Vehicle[] {
  const { agencyId, category, brand, transmission, fuel, minPrice, maxPrice, sortBy } = filters;
  const wantedCategory = category && category !== 'Tous les types' ? category.toLowerCase() : null;
  const wantedBrand = brand ? brand.toLowerCase() : null;

  const result = vehicles.filter((vehicle) => {
    if (agencyId && vehicle.agency_id !== agencyId) return false;
    if (wantedCategory && (vehicle.category ?? '').toLowerCase() !== wantedCategory) return false;
    if (wantedBrand && (vehicle.brand ?? '').toLowerCase() !== wantedBrand) return false;
    if (transmission && vehicle.transmission !== transmission) return false;
    if (fuel && vehicle.fuel !== fuel) return false;
    if (minPrice && vehicle.daily_price < minPrice) return false;
    if (maxPrice && vehicle.daily_price > maxPrice) return false;
    return true;
  });

  // filter() a déjà produit un nouveau tableau : le tri sur place ne touche pas la liste en cache
  if (sortBy === 'price_asc') return result.sort((a, b) => a.daily_price - b.daily_price);
  if (sortBy === 'price_desc') return result.sort((a, b) => b.daily_price - a.daily_price);
  return result;
}
