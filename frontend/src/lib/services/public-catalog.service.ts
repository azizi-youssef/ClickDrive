import { logger } from '@/lib/observability/logger';
import { PUBLIC_CATALOG_TAG } from '@/lib/cache/public-catalog';
import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { agenciesService } from '@/lib/services/agencies.service';
import { vehiclesService } from '@/lib/services/vehicles.service';
import type { Agency, SearchFilters, Vehicle } from '@/types';
import { toPublicVehicles } from '@/lib/vehicles/public';
import { toPublicAgencies } from '@/lib/agencies/public';
import { filterCatalogVehicles } from '@/lib/catalog/public-filters';

export type PublicCatalog = { vehicles: Vehicle[]; agencies: Agency[] };

/**
 * Délai de mise en cache du catalogue public (accueil, recherche, fiches, API publiques).
 * Court, car les pages publiques ne reçoivent plus les changements en direct (pas de WebSocket) :
 * un changement de prix ou de statut apparaît au plus tard une vingtaine de secondes plus tard côté serveur.
 * Le cache de données est partagé entre les visiteurs : deux lectures de la base par délai, quel que soit
 * le nombre de visiteurs.
 */
export const PUBLIC_CATALOG_REVALIDATE_SECONDS = 20;

async function loadPublicCatalog(withoutSession: boolean): Promise<PublicCatalog> {
  const [agencies, vehicles] = await Promise.all([
    withoutSession ? agenciesService.getActiveAgenciesWithoutSession() : agenciesService.getAgencies(true),
    vehiclesService.getVehicles(),
  ]);
  const withCounts = agencies.map((agency) => ({
    ...agency,
    vehicle_count: agency.vehicle_count ?? vehicles.filter((vehicle) => vehicle.agency_id === agency.id).length,
  }));
  // Sérialisation explicite : seules des données JSON passent au composant client (et au cache)
  return JSON.parse(JSON.stringify({ vehicles: toPublicVehicles(vehicles), agencies: toPublicAgencies(withCounts) }));
}

/**
 * Mis en cache 20 s : une page très visitée ne relit plus la base à chaque visite. Le client admin
 * (sans cookies) est requis dans une fonction mise en cache ; sans lui, lecture directe.
 * Une erreur n'est jamais mise en cache (elle est levée, puis rattrapée ci-dessous).
 */
const cachedPublicCatalog = unstable_cache(() => loadPublicCatalog(true), ['public-catalog-v1'], {
  revalidate: PUBLIC_CATALOG_REVALIDATE_SECONDS,
  tags: [PUBLIC_CATALOG_TAG],
});

/**
 * Données publiques du catalogue pour le rendu serveur : mêmes services et même forme
 * que GET /api/vehicles et GET /api/agencies (agences actives, nombre de véhicules).
 * Renvoie null en cas d'échec : la page retombe alors sur le chargement côté navigateur.
 * Lue une seule fois par requête (pied de page, page, métadonnées partagent le résultat).
 */
export const getPublicCatalog = cache(async (): Promise<PublicCatalog | null> => {
  try {
    return process.env.SUPABASE_SERVICE_ROLE_KEY ? await cachedPublicCatalog() : await loadPublicCatalog(false);
  } catch (error) {
    unstable_rethrow(error); // signaux internes de Next (rendu dynamique) : jamais avalés
    logger.error('public_catalog.prechargement_impossible', { error });
    return null;
  }
});

/**
 * Véhicules publics filtrés (et, avec des dates, limités à ceux qui sont libres), à partir du catalogue en
 * cache : aucune lecture de la liste en base. Avec des dates, une seule lecture : la fonction SQL
 * vehicle_availability sur les véhicules retenus (même source de vérité que la recherche).
 * Renvoie null si le catalogue ou la disponibilité est illisible : l'appelant lit alors la base lui-même
 * (et remonte l'erreur éventuelle), jamais « tout est disponible » faute de réponse.
 */
export async function getPublicVehicles(filters: SearchFilters = {}): Promise<Vehicle[] | null> {
  const catalog = await getPublicCatalog();
  if (!catalog) return null;

  const { startDate, endDate, ...catalogFilters } = filters;
  const vehicles = filterCatalogVehicles(catalog.vehicles, catalogFilters);
  if (!startDate || !endDate) return vehicles;
  if (vehicles.length === 0) return [];

  const availability = await vehiclesService.getAvailabilityForVehicles(
    vehicles.map((vehicle) => vehicle.id),
    startDate,
    endDate
  );
  if (!availability) return null;
  return vehicles.filter((vehicle) => availability[vehicle.id] === true);
}

/**
 * Véhicule public du catalogue en cache, par adresse (slug) ou, selon `match`, aussi par identifiant.
 * null : absent du cache (nouveau véhicule, dépublié, catalogue illisible) : l'appelant interroge la base.
 */
export async function findPublicVehicle(ref: string, match: 'slug' | 'slug-or-id' = 'slug-or-id'): Promise<Vehicle | null> {
  const catalog = await getPublicCatalog();
  if (!catalog) return null;
  return (
    catalog.vehicles.find((vehicle) => vehicle.slug === ref || (match === 'slug-or-id' && vehicle.id === ref)) ?? null
  );
}
