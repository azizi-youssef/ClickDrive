import { logger } from '@/lib/observability/logger';
import { contractsService } from './contracts.service';
import { customerInfoService } from './customer-info.service';
import { generationService } from './generation.service';
import { ContractServiceError } from './service-shared';

/**
 * Intégration à la réservation : quand l'agence accepte une demande, le contrat est préparé (jamais généré automatiquement).
 *
 *   réservation acceptée → contrat créé (modèle actif choisi par la règle explicite) → données vérifiées
 *   → informations manquantes demandées au client par e-mail → « prêt pour la génération » → l'agence génère et relit
 *
 * Exécuté après la réponse HTTP : un échec n'affecte JAMAIS l'acceptation de la réservation. Sans modèle actif, ou si l'agence n'a
 * pas encore configuré ses contrats, rien n'est fait (aucune erreur). Aucune donnée personnelle n'est journalisée.
 */
export async function prepareContractAfterApproval(input: { bookingId: string; agencyId: string; actorId: string; appUrl: string }): Promise<void> {
  try {
    const created = await contractsService.create({ agencyId: input.agencyId, actorId: input.actorId, bookingId: input.bookingId });
    const evaluation = await generationService.evaluate(input.agencyId, input.actorId, created.contractId);
    if (!evaluation.ready) {
      await customerInfoService.requestFromCustomer(input.agencyId, input.actorId, created.contractId, input.appUrl);
    }
  } catch (error) {
    // Attendu quand l'agence n'utilise pas encore les contrats : aucun modèle actif, droit manquant…
    const code = error instanceof ContractServiceError ? error.code : 'unexpected';
    if (!['no_template', 'ambiguous_template', 'forbidden', 'booking_not_eligible'].includes(code)) {
      logger.error('contracts.preparation_du_contrat_apres_acceptation', { error: code });
    }
  }
}
