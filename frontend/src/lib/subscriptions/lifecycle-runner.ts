import { logger } from '@/lib/observability/logger';
import { contactInbox, sendEmail } from '@/lib/email/send';
import { subscriptionReminderEmail, subscriptionTeamDigestEmail } from '@/lib/email/templates';
import {
  subscriptionService,
  type SubscriptionLifecycleReport,
  type SubscriptionReminderCandidate,
} from '@/lib/services/subscription.service';

export type SubscriptionRunReport = {
  /** Faux : simulation (SUBSCRIPTION_LIFECYCLE_ENABLED absent), rien n'a été modifié ni envoyé */
  enabled: boolean;
  lifecycle: SubscriptionLifecycleReport;
  /** Relances qui partiraient (simulation) ou qui sont parties */
  remindersDue: number;
  remindersSent: number;
  remindersSkipped: number;
  failures: number;
};

/**
 * Un passage quotidien : échéances (retard, résiliation, fin d'essai, expiration) puis relances par e-mail.
 *
 * Garde-fou : tant que `enabled` est faux, seule la simulation est exécutée. Les abonnements existants n'ont
 * jamais été échus automatiquement ; les basculer d'un coup (et écrire à toutes les agences) avant que
 * l'administration ait régularisé les échéances serait une erreur.
 *
 * Une relance sans canal abouti (clé e-mail absente, adresse invalide) n'est pas journalisée : elle sera
 * retentée au passage suivant. Une relance partie est journalisée une fois par agence, type et échéance.
 */
export async function runSubscriptionLifecycle(options: { enabled: boolean; appUrl: string }): Promise<SubscriptionRunReport> {
  const lifecycle = await subscriptionService.runLifecycle(options.enabled);
  const candidates = await subscriptionService.reminderCandidates();
  const report: SubscriptionRunReport = {
    enabled: options.enabled,
    lifecycle,
    remindersDue: candidates.length,
    remindersSent: 0,
    remindersSkipped: 0,
    failures: 0,
  };
  if (!options.enabled) return report;

  const sent: SubscriptionReminderCandidate[] = [];
  for (const candidate of candidates) {
    const message = subscriptionReminderEmail({
      kind: candidate.kind,
      agencyName: candidate.agencyName,
      planName: candidate.planName,
      amount: candidate.amount,
      billingCycleEnd: candidate.billingCycleEnd,
      daysLeft: candidate.daysLeft,
      trial: candidate.status === 'TRIAL',
      subscriptionUrl: `${options.appUrl}/agency`,
    });
    try {
      const result = await sendEmail({ to: candidate.agencyEmail ?? '', ...message });
      if (result.status === 'sent') {
        await subscriptionService.recordReminder(candidate, 'sent');
        report.remindersSent += 1;
        sent.push(candidate);
      } else if (result.status === 'skipped') {
        report.remindersSkipped += 1;
      } else {
        report.failures += 1;
      }
    } catch (error) {
      report.failures += 1;
      logger.error('abonnements.relance_non_traitee', { error });
    }
  }

  const changed =
    lifecycle.toPastDue + lifecycle.toCancelled + lifecycle.trialsExpired + lifecycle.toExpired > 0 || sent.length > 0;
  if (changed) {
    const digest = subscriptionTeamDigestEmail({
      ...lifecycle,
      reminders: sent.map((c) => ({ agencyName: c.agencyName, kind: c.kind, billingCycleEnd: c.billingCycleEnd })),
      adminUrl: `${options.appUrl}/admin/finance`,
    });
    await sendEmail({ to: contactInbox(), ...digest }).catch(() => undefined);
  }
  return report;
}
