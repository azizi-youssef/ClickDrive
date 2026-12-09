import { logger } from '@/lib/observability/logger';
import { revalidateTag } from 'next/cache';

/** Étiquette commune des données publiques mises en cache (catalogue, fiches agence) : voir public-catalog.service et agencies/[slug]/data */
export const PUBLIC_CATALOG_TAG = 'public-catalog';

/**
 * À appeler APRÈS une écriture réussie qui change ce que voient les visiteurs (véhicule, agence, statut, logo…) :
 * le cache de DONNÉES partagé est vidé tout de suite (`expire: 0`) ainsi que les pages ISR qui portent l'étiquette,
 * au lieu d'attendre la fin de son délai de 20 s (catalogue) ou 60 s (fiche d'agence).
 * Ne vide PAS le cache HTTP des API publiques (`s-maxage` 15 s pour /api/vehicles et /api/agencies, 30 s pour
 * /api/reviews, 30 s + 60 s de revalidation pour la pastille de disponibilité) : un client d'API peut donc voir
 * une valeur vieille de 15 à 90 s. Aucune donnée personnelle n'y figure, et la disponibilité réelle est toujours
 * revérifiée en base à l'envoi de la demande. Une erreur d'invalidation ne doit jamais faire échouer l'écriture déjà faite : le délai
 * du cache reste le filet de sécurité.
 */
export function invalidatePublicCatalog(): void {
  try {
    revalidateTag(PUBLIC_CATALOG_TAG, { expire: 0 });
  } catch (error) {
    logger.warn('cache.invalidation_du_catalogue_public_impossible', { error });
  }
}
