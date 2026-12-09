import { logger } from '@/lib/observability/logger';
import { PUBLIC_CATALOG_TAG } from '@/lib/cache/public-catalog';
import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import { agenciesService } from '@/lib/services/agencies.service';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { getPublicVehicles } from '@/lib/services/public-catalog.service';
import { toPublicVehicles } from '@/lib/vehicles/public';
import type { Agency, Vehicle } from '@/types';

/** Signal interne : agence absente. Levé dans la fonction mise en cache pour qu'un « introuvable » n'y soit jamais gardé */
const AGENCY_NOT_FOUND = 'PublicAgencyNotFound';

/**
 * Fiche d'agence mise en cache 60 s, partagée entre les visiteurs (lecture sans cookies : la RLS du rôle anon
 * ne renvoie que les agences actives et non archivées). Seules les agences existantes y entrent : une adresse
 * inventée ne crée aucune entrée de cache.
 */
const cachedPublicAgency = unstable_cache(
  async (slug: string): Promise<Agency> => {
    const agency = await agenciesService.getActiveAgencyBySlugWithoutSession(slug);
    if (!agency) throw Object.assign(new Error('Agence introuvable.'), { name: AGENCY_NOT_FOUND });
    return JSON.parse(JSON.stringify(agency)) as Agency;
  },
  ['public-agency-by-slug-v1'],
  { revalidate: 60, tags: [PUBLIC_CATALOG_TAG] }
);

/**
 * Agence publique : active et non archivée (les autres ne sont ni indexées ni décrites).
 * Une erreur d'accès à la base est propagée (page d'erreur), jamais présentée comme « introuvable ».
 * Mise en cache pour la requête : métadonnées, layout et page ne lisent la base qu'une fois ; entre
 * requêtes, le cache de données de 60 s évite de relire l'agence à chaque visite.
 */
export const loadPublicAgency = cache(async (slug: string): Promise<Agency | null> => {
  try {
    const agency = await cachedPublicAgency(decodeURIComponent(slug));
    if (agency.status !== 'ACTIVE' || ('archived_at' in agency && agency.archived_at)) return null;
    return agency;
  } catch (error) {
    if (error instanceof Error && error.name === AGENCY_NOT_FOUND) return null;
    throw error;
  }
});

/** Champs de l'agence affichés sur sa fiche publique (aucune coordonnée interne : téléphone, e-mail…) */
export type AgencyProfileData = Pick<
  Agency,
  | 'id'
  | 'slug'
  | 'name'
  | 'description'
  | 'address'
  | 'city'
  | 'latitude'
  | 'longitude'
  | 'logo_url'
  | 'banner_url'
  | 'verified'
  | 'rating'
  | 'review_count'
  | 'created_at'
  | 'opening_hours'
  | 'languages'
  | 'cancellation_policy'
  | 'delivery_fee_airport'
  | 'delivery_fee_port'
>;

export function toAgencyProfile(agency: Agency): AgencyProfileData {
  return {
    id: agency.id,
    slug: agency.slug,
    name: agency.name,
    description: agency.description ?? '',
    address: agency.address ?? '',
    city: agency.city ?? '',
    latitude: agency.latitude,
    longitude: agency.longitude,
    logo_url: agency.logo_url,
    banner_url: agency.banner_url,
    verified: Boolean(agency.verified),
    rating: Number(agency.rating) || 0,
    review_count: Number(agency.review_count) || 0,
    created_at: agency.created_at,
    opening_hours: agency.opening_hours?.trim() || null,
    languages: Array.isArray(agency.languages) ? agency.languages : [],
    cancellation_policy: agency.cancellation_policy?.trim() || null,
    delivery_fee_airport: agency.delivery_fee_airport == null ? null : Number(agency.delivery_fee_airport),
    delivery_fee_port: agency.delivery_fee_port == null ? null : Number(agency.delivery_fee_port),
  };
}

/**
 * Flotte publiée de l'agence, même service et même projection publique que GET /api/vehicles?agencyId=…
 * (ni plaque, ni n° interne, ni documents). Renvoie null en cas d'échec : la page charge alors côté navigateur.
 */
export async function loadAgencyVehicles(agencyId: string): Promise<Vehicle[] | null> {
  try {
    // Catalogue public en cache (aucune lecture de la liste en base) ; lecture directe si le cache est illisible
    const cached = await getPublicVehicles({ agencyId });
    const vehicles = cached ?? (await vehiclesService.getVehicles({ agencyId }));
    // Sérialisation explicite : seules des données JSON passent au composant client
    return JSON.parse(JSON.stringify(toPublicVehicles(vehicles))) as Vehicle[];
  } catch (error) {
    logger.error('agency_page.flotte_indisponible', { error });
    return null;
  }
}
