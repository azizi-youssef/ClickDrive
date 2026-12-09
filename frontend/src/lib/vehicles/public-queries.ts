import { logger } from '@/lib/observability/logger';
import { cache } from 'react';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { findPublicVehicle, getPublicCatalog } from '@/lib/services/public-catalog.service';
import { findSameModelAlternatives } from '@/lib/availability/engine';
import { toPublicVehicle, toPublicVehicles } from '@/lib/vehicles/public';
import type { Vehicle } from '@/types';

/** Règles de visibilité publique (identiques à GET /api/vehicles/[ref]) */
export function isPubliclyVisible(vehicle: Vehicle): boolean {
  const record = vehicle as Vehicle & { archived_at?: string | null };
  const agency = vehicle.agency as (Vehicle['agency'] & { archived_at?: string | null }) | undefined;
  return Boolean(vehicle.published && !record.archived_at && agency?.status === 'ACTIVE' && !agency?.archived_at);
}

/**
 * Véhicule public par slug, mis en cache pour la durée de la requête (métadonnées + page = une seule lecture).
 * Catalogue public en cache d'abord (aucune lecture en base) ; un véhicule absent du cache (nouveau, dépublié,
 * adresse inconnue) est cherché en base, avec les mêmes règles de visibilité.
 * Une erreur d'accès à la base est propagée (page d'erreur), jamais transformée en « introuvable ».
 */
export const getPublicVehicleBySlug = cache(async (slug: string): Promise<Vehicle | null> => {
  const decoded = decodeURIComponent(slug);
  const cached = await findPublicVehicle(decoded, 'slug');
  if (cached && isPubliclyVisible(cached)) return cached;
  const vehicle = await vehiclesService.getVehicleBySlug(decoded);
  return vehicle && isPubliclyVisible(vehicle) ? toPublicVehicle(vehicle) : null;
});

/** Alternatives du même modèle (ou même catégorie et boîte), au plus `limit`, en projection publique */
export async function getPublicAlternatives(vehicle: Vehicle, limit = 6): Promise<Vehicle[]> {
  try {
    // Catalogue public en cache : aucune relecture de toute la flotte à chaque fiche consultée
    const cached = await getPublicCatalog();
    const catalog = cached ? cached.vehicles : await vehiclesService.getVehicles();
    return toPublicVehicles(
      findSameModelAlternatives({ currentVehicle: vehicle, allVehicles: catalog, allBookings: [] }).slice(0, limit)
    );
  } catch (error) {
    logger.error('public_queries.alternatives_indisponibles', { error });
    return [];
  }
}
