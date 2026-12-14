'use client';

import { useState } from 'react';
import { Modal } from '@/components/agency/shell/Dialog';
import { Btn } from '@/components/admin/AdminUI';
import type { SubscriptionPlan } from '@/types';

const fieldClass =
  'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-ink outline-none focus:border-ink focus-visible:ring-2 focus-visible:ring-ink/20';
const labelClass = 'block text-xs font-bold text-slate-700';

/**
 * Modification du nombre de véhicules d'une formule. PATCH /api/admin/subscription-plans : une transaction SQL
 * conserve l'ordre des formules, refuse toute modification qui mettrait une agence abonnée en infraction et
 * enregistre le motif au journal d'audit.
 */
export function PlanCapacityEditor({
  plan,
  nextPlan,
  onClose,
  onDone,
}: {
  plan: SubscriptionPlan;
  /** Formule suivante : son minimum suit automatiquement (capacité + 1) */
  nextPlan?: SubscriptionPlan;
  onClose: () => void;
  onDone: (plans: SubscriptionPlan[], message: string) => void;
}) {
  const [capacity, setCapacity] = useState(String(plan.max_vehicles ?? ''));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = Number(capacity);
  const valid = Number.isInteger(value) && value >= 1 && value <= 10_000;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid) {
      setError('La capacité doit être un nombre entier de 1 à 10 000.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/subscription-plans', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planSlug: plan.slug, maxVehicles: value, reason: reason.trim() }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error || 'Capacité non enregistrée.');
        return;
      }
      onDone(json.data.plans as SubscriptionPlan[], json.data.changed ? `${plan.name} : capacité portée à ${value} véhicules.` : 'Aucun changement.');
    } catch {
      setError('Erreur réseau : la capacité n’a pas été enregistrée.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Capacité de la formule ${plan.name}`}
      description={`Actuellement : de ${plan.min_vehicles} à ${plan.max_vehicles ?? '∞'} véhicules (voitures et motos confondues)`}
      onClose={onClose}
      footer={
        <>
          <Btn variant="secondary" type="button" onClick={onClose} disabled={busy}>
            Annuler
          </Btn>
          <Btn variant="primary" type="submit" form="plan-capacity-form" loading={busy}>
            Enregistrer
          </Btn>
        </>
      }
    >
      <form id="plan-capacity-form" onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="plan-capacity" className={labelClass}>
            Nombre maximal de véhicules (voitures et motos confondues)
          </label>
          <input
            id="plan-capacity"
            type="number"
            min={1}
            max={10000}
            step={1}
            inputMode="numeric"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            className={fieldClass}
            required
          />
          <p className="mt-1.5 text-xs text-slate-500">
            Dès cette capacité atteinte, l’ajout d’un véhicule est bloqué pour les agences de cette formule.
            {nextPlan && valid ? ` La formule « ${nextPlan.name} » commencera à ${value + 1} véhicules.` : ''}
          </p>
        </div>
        <div>
          <label htmlFor="plan-capacity-reason" className={labelClass}>
            Motif (obligatoire, conservé dans le journal)
          </label>
          <textarea
            id="plan-capacity-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={500}
            className={fieldClass}
            required
          />
        </div>
        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
