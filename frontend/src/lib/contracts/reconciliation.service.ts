import { logger } from '@/lib/observability/logger';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { CONTRACTS_BUCKET, dbFailure } from './service-shared';

/**
 * Réconciliation Storage / PostgreSQL des contrats.
 *
 * Le dépôt d'un fichier et l'enregistrement en base ne forment pas une transaction : un arrêt entre les deux laisse un fichier
 * sans ligne (orphelin), et une suppression manuelle dans le tableau de bord laisse une ligne sans fichier. Cette tâche compare les
 * deux côtés (fonction SQL en lecture seule `contract_storage_reconciliation`) :
 *   - fichiers `generated/` non référencés, assez anciens, dont le contrat n'est pas en cours de génération → SUPPRIMÉS (si `apply`) ;
 *   - fichiers `signed/` et `templates/` non référencés → SIGNALÉS seulement (pièces à conserver tant qu'un humain n'a pas tranché) ;
 *   - lignes dont le fichier a disparu → SIGNALÉES (contrat sans pièce : jamais corrigé automatiquement).
 * Sans `apply`, rien n'est supprimé (simulation). La suppression passe par l'API Storage, jamais par SQL.
 */

export const GENERATED_OBJECT_PATTERN =
  /^generated\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/contract-\d{1,6}\.(pdf|docx)$/;

const DELETE_BATCH = 100;

export type MissingObject = { kind: 'generated' | 'signed' | 'template'; id: string; path: string };

export type ReconciliationReport = {
  applied: boolean;
  /** Faux dès qu'une ligne n'a plus son fichier (à traiter par un humain) */
  healthy: boolean;
  unreferencedGenerated: number;
  deletedGenerated: number;
  unreferencedSigned: string[];
  unreferencedTemplates: string[];
  missingObjects: MissingObject[];
};

type RpcReport = {
  ok?: boolean;
  unreferencedGenerated?: string[];
  unreferencedSigned?: string[];
  unreferencedTemplates?: string[];
  missingObjects?: MissingObject[];
};

export async function runContractReconciliation(options: { apply: boolean; minAgeMinutes?: number; limit?: number }): Promise<ReconciliationReport> {
  const supabase = await requireServiceRoleClient('contracts.reconciliation');
  const { data, error } = await supabase.rpc('contract_storage_reconciliation', {
    p_min_age_minutes: options.minAgeMinutes ?? 1440,
    p_limit: options.limit ?? 500,
  });
  if (error) throw dbFailure('réconciliation du stockage', error);
  const report = (data ?? {}) as RpcReport;
  if (!report.ok) throw dbFailure('réconciliation du stockage', { message: 'réponse inattendue' });

  // Garde-fou : seul un chemin « generated/…/contract-N.pdf|docx » bien formé peut être supprimé, quoi que renvoie la base
  const deletable = (report.unreferencedGenerated ?? []).filter((path) => GENERATED_OBJECT_PATTERN.test(path));
  let deleted = 0;
  if (options.apply) {
    for (let index = 0; index < deletable.length; index += DELETE_BATCH) {
      const batch = deletable.slice(index, index + DELETE_BATCH);
      const { error: removeError } = await supabase.storage.from(CONTRACTS_BUCKET).remove(batch);
      if (removeError) {
        logger.error('contracts.suppression_de_fichiers_orphelins_impossible', { error: removeError });
        break;
      }
      deleted += batch.length;
    }
  }

  const missingObjects = report.missingObjects ?? [];
  if (missingObjects.length > 0) {
    logger.error('contracts.missing_storage_objects', { count: missingObjects.length });
  }

  return {
    applied: options.apply,
    healthy: missingObjects.length === 0,
    unreferencedGenerated: deletable.length,
    deletedGenerated: deleted,
    unreferencedSigned: report.unreferencedSigned ?? [],
    unreferencedTemplates: report.unreferencedTemplates ?? [],
    missingObjects,
  };
}
