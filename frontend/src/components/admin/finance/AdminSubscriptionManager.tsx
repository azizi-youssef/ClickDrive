'use client';

import { useState } from 'react';
import { Modal } from '@/components/agency/shell/Dialog';
import { Btn } from '@/components/admin/AdminUI';
import { formatPrice } from '@/lib/utils';
import type { AgencySubscription, SubscriptionPlan } from '@/types';

type Action = 'record_payment' | 'change_plan' | 'start_trial' | 'set_custom_limit' | 'set_auto_renew' | 'cancel';

const ACTIONS: { value: Action; label: string; hint: string }[] = [
  { value: 'record_payment', label: 'Enregistrer un paiement', hint: 'Un règlement a été reçu : l’échéance est prolongée et le paiement est inscrit au registre.' },
  { value: 'change_plan', label: 'Changer de formule', hint: 'Changement direct, hors demande de l’agence. Motif obligatoire ; la flotte doit tenir dans la nouvelle formule.' },
  { value: 'start_trial', label: 'Accorder un essai', hint: 'Essai gratuit sans paiement ; à la fin, l’abonnement expire s’il n’est pas régularisé.' },
  { value: 'set_custom_limit', label: 'Limite sur mesure', hint: 'Remplace la capacité de la formule (devis). Laissez vide pour revenir à la capacité de la formule.' },
  { value: 'set_auto_renew', label: 'Renouvellement', hint: 'Sans renouvellement, l’abonnement est résilié à son échéance au lieu de passer en retard de paiement.' },
  { value: 'cancel', label: 'Résilier', hint: 'L’abonnement est résilié : la capacité retombe sur le palier correspondant à la flotte actuelle.' },
];

const fieldClass =
  'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-ink outline-none focus:border-ink focus-visible:ring-2 focus-visible:ring-ink/20';
const labelClass = 'block text-xs font-bold text-slate-700';

/**
 * Gestion de l'abonnement d'une agence par l'administration. Chaque action passe par PATCH /api/admin/subscriptions :
 * une transaction SQL contrôle la flotte, alimente le registre des paiements et le journal d'audit.
 */
export function AdminSubscriptionManager({
  subscription,
  plans,
  onClose,
  onDone,
}: {
  subscription: AgencySubscription;
  plans: SubscriptionPlan[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [action, setAction] = useState<Action>('record_payment');
  const [planSlug, setPlanSlug] = useState(subscription.plan.slug);
  const [months, setMonths] = useState('1');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('14');
  const [limit, setLimit] = useState(subscription.vehicle_capacity === null ? '' : String(subscription.vehicle_capacity));
  const [autoRenew, setAutoRenew] = useState(subscription.auto_renew);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = ACTIONS.find((a) => a.value === action)!;
  const monthly = subscription.plan.price_monthly;

  function payload(): Record<string, unknown> {
    const agencyId = subscription.agency_id;
    const money = amount.trim() === '' ? undefined : Number(amount.replace(',', '.'));
    switch (action) {
      case 'record_payment':
        return { action, agencyId, paymentReference: reference.trim(), months: Number(months), amount: money, reason: reason.trim() || undefined };
      case 'change_plan':
        return { action, agencyId, planSlug, reason: reason.trim(), amount: money, paymentReference: reference.trim() || undefined };
      case 'start_trial':
        return { action, agencyId, planSlug, days: Number(days), reason: reason.trim() };
      case 'set_custom_limit':
        return { action, agencyId, limit: limit.trim() === '' ? null : Number(limit), reason: reason.trim() };
      case 'set_auto_renew':
        return { action, agencyId, autoRenew };
      case 'cancel':
        return { action, agencyId, reason: reason.trim() };
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/subscriptions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error || 'Action non enregistrée.');
        return;
      }
      onDone(`${current.label} : ${subscription.agency_name ?? 'agence'} mise à jour.`);
    } catch {
      setError('Erreur réseau : l’action n’a pas été enregistrée.');
    } finally {
      setBusy(false);
    }
  }

  const needsReason = action === 'change_plan' || action === 'start_trial' || action === 'set_custom_limit' || action === 'cancel';

  return (
    <Modal
      title={`Abonnement de ${subscription.agency_name ?? 'l’agence'}`}
      description={`${subscription.plan.name} · ${formatPrice(monthly)} / mois · ${subscription.current_vehicles_count} véhicule(s)`}
      onClose={onClose}
      footer={
        <>
          <Btn variant="secondary" type="button" onClick={onClose} disabled={busy}>
            Annuler
          </Btn>
          <Btn variant={action === 'cancel' ? 'danger' : 'primary'} type="submit" form="subscription-manager-form" loading={busy}>
            Confirmer
          </Btn>
        </>
      }
    >
      <form id="subscription-manager-form" onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="sub-action" className={labelClass}>
            Action
          </label>
          <select id="sub-action" value={action} onChange={(e) => setAction(e.target.value as Action)} className={fieldClass}>
            {ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-xs text-slate-500">{current.hint}</p>
        </div>

        {(action === 'change_plan' || action === 'start_trial') && (
          <div>
            <label htmlFor="sub-plan" className={labelClass}>
              Formule
            </label>
            <select id="sub-plan" value={planSlug} onChange={(e) => setPlanSlug(e.target.value)} className={fieldClass}>
              {plans.map((p) => (
                <option key={p.id} value={p.slug}>
                  {p.name} ({formatPrice(p.price_monthly)})
                </option>
              ))}
            </select>
          </div>
        )}

        {action === 'record_payment' && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="sub-months" className={labelClass}>
                Mois payés
              </label>
              <select id="sub-months" value={months} onChange={(e) => setMonths(e.target.value)} className={fieldClass}>
                {[1, 2, 3, 6, 12].map((m) => (
                  <option key={m} value={m}>
                    {m} mois
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="sub-amount" className={labelClass}>
                Montant reçu (DH)
              </label>
              <input
                id="sub-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={String(monthly * Number(months))}
                className={fieldClass}
              />
            </div>
          </div>
        )}

        {(action === 'record_payment' || action === 'change_plan') && (
          <div>
            <label htmlFor="sub-reference" className={labelClass}>
              Référence du paiement{action === 'change_plan' ? ' (si un montant est encaissé)' : ''}
            </label>
            <input id="sub-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} className={fieldClass} required={action === 'record_payment'} />
          </div>
        )}

        {action === 'change_plan' && (
          <div>
            <label htmlFor="sub-amount-change" className={labelClass}>
              Montant encaissé (DH, laisser vide pour un geste commercial)
            </label>
            <input id="sub-amount-change" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={fieldClass} />
          </div>
        )}

        {action === 'start_trial' && (
          <div>
            <label htmlFor="sub-days" className={labelClass}>
              Durée de l’essai (jours)
            </label>
            <input id="sub-days" type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} className={fieldClass} />
          </div>
        )}

        {action === 'set_custom_limit' && (
          <div>
            <label htmlFor="sub-limit" className={labelClass}>
              Nombre de véhicules autorisés
            </label>
            <input id="sub-limit" type="number" min={1} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="Vide : capacité de la formule" className={fieldClass} />
          </div>
        )}

        {action === 'set_auto_renew' && (
          <label className="flex items-center gap-2 text-sm font-semibold text-ink">
            <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} className="h-4 w-4" />
            Renouvellement attendu à l’échéance
          </label>
        )}

        {(needsReason || action === 'record_payment') && (
          <div>
            <label htmlFor="sub-reason" className={labelClass}>
              {needsReason ? 'Motif (obligatoire, conservé dans le journal)' : 'Note (facultative)'}
            </label>
            <textarea id="sub-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className={fieldClass} required={needsReason} />
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
