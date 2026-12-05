'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  Loader2,
  AlertCircle,
  ArrowRight,
  HelpCircle,
} from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { heading } from '@/lib/design/tokens';
import type { AgencySubscription, PlanChangeRequest, SubscriptionPayment, SubscriptionPlan } from '@/types';
import { PendingPlanChangeBanner } from './PendingPlanChangeBanner';
import { FleetCapacityCard } from './FleetCapacityCard';
import { AgencySubscriptionModal } from './AgencySubscriptionModal';
import { platformWhatsAppUrl } from '@/lib/constants/contact';

interface Props {
  agencyId: string;
}

export function AgencySubscriptionPanel({ agencyId }: Props) {
  const [subscription, setSubscription] = useState<AgencySubscription | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingChange, setPendingChange] = useState<PlanChangeRequest | null>(null);
  const [payments, setPayments] = useState<SubscriptionPayment[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [subRes, plansRes] = await Promise.all([
        fetch(`/api/agencies/${agencyId}/subscription`),
        fetch('/api/subscriptions/plans'),
      ]);

      const subJson = await subRes.json();
      const plansJson = await plansRes.json();

      if (!subRes.ok || !subJson.success) {
        throw new Error(subJson.error || "Impossible de charger l'abonnement.");
      }

      setSubscription(subJson.data);
      setPendingChange(subJson.pendingChange ?? null);
      setPayments(Array.isArray(subJson.payments) ? subJson.payments : []);
      if (plansJson.success && Array.isArray(plansJson.data)) {
        setPlans(plansJson.data);
      }
    } catch (err: unknown) {
      setError((err instanceof Error ? err.message : '') || 'Erreur lors du chargement des informations de forfait.');
    } finally {
      setLoading(false);
    }
  }, [agencyId]);

  useEffect(() => {
    queueMicrotask(() => void loadData());
  }, [loadData]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center rounded-2xl border border-slate-200 bg-white">
        <div className="flex items-center gap-3 text-slate-500">
          <Loader2 className="h-6 w-6 animate-spin text-ink" />
          <span className="text-sm font-medium">Chargement de votre forfait…</span>
        </div>
      </div>
    );
  }

  if (error || !subscription) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <AlertCircle className="mx-auto h-8 w-8 text-red-600" />
        <p className="mt-2 text-sm font-semibold text-red-900">{error || 'Erreur inconnue'}</p>
        <button
          type="button"
          onClick={() => void loadData()}
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-action px-4 py-2 text-xs font-semibold text-white hover:bg-action-hover transition-colors duration-fast"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Réessayer
        </button>
      </div>
    );
  }

  const { plan } = subscription;

  return (
    <div className="space-y-6">
      {/* En-tête de section */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          {/* Le titre de page (« Forfait et capacité ») suffit : pas de second titre qui le répète */}
          <p className="text-sm text-slate-500">
            <Sparkles className="me-1.5 inline h-4 w-4 -translate-y-px text-accent-text" aria-hidden="true" />
            Gérez votre capacité de véhicules : <strong>le montant de vos réservations vous revient entièrement</strong>.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 min-h-11 rounded-xl bg-action px-4 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-action-hover transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Changer de formule / Capacité
        </button>
      </div>

      {pendingChange && (
        <PendingPlanChangeBanner agencyId={agencyId} request={pendingChange} onCancelled={() => setPendingChange(null)} />
      )}

      {/* Carte d'état de capacité */}
      <FleetCapacityCard
        subscription={subscription}
        onOpenUpgradeModal={() => setModalOpen(true)}
      />

      {/* Informations sur l'abonnement actif */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Formule actuelle</span>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-xl font-black text-slate-900">{plan.name}</span>
            {plan.badge && (
              <span className="rounded-full bg-neutral-soft px-2 py-0.5 text-[11px] font-bold text-ink">
                {plan.badge}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {plan.max_vehicles ? `Jusqu'à ${plan.max_vehicles} véhicules` : 'Véhicules illimités'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Tarif mensuel</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-xl font-black text-slate-900">{formatPrice(plan.price_monthly)}</span>
            <span className="text-xs text-slate-500">/ mois</span>
          </div>
          <p className="mt-1 text-xs text-emerald-700 font-semibold flex items-center gap-1">
            <CheckCircle2 className="h-3 w-3" />
Vos locations vous reviennent en totalité
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Prochain renouvellement</span>
          <div className="mt-2 text-xl font-black text-slate-900">
            {new Date(subscription.billing_cycle_end).toLocaleDateString('fr-FR', {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            })}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {subscription.status === 'CANCELLED'
              ? 'Abonnement résilié'
              : subscription.status === 'EXPIRED' || subscription.status === 'PAST_DUE'
                ? 'Échéance dépassée'
                : subscription.days_remaining > 0
                  ? `Dans ${subscription.days_remaining} jour${subscription.days_remaining > 1 ? 's' : ''}`
                  : 'Échéance aujourd’hui'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Statut du compte</span>
          <div className="mt-2 flex items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold',
                subscription.status === 'ACTIVE'
                  ? 'bg-emerald-100 text-emerald-800'
                  : subscription.status === 'TRIAL'
                    ? 'bg-info-soft text-info'
                    : subscription.status === 'CANCELLED'
                      ? 'bg-slate-100 text-slate-700'
                      : subscription.status === 'EXPIRED'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-800'
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {subscription.status === 'ACTIVE'
                ? 'Actif'
                : subscription.status === 'TRIAL'
                  ? 'Période d’essai'
                  : subscription.status === 'PAST_DUE'
                    ? 'Paiement en retard'
                    : subscription.status === 'EXPIRED'
                      ? 'Expiré'
                      : 'Résilié'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {subscription.auto_renew ? 'Renouvellement attendu à chaque échéance' : 'Sans renouvellement : arrêt à l’échéance'}
          </p>
        </div>
      </div>

      {/* État de paiement : ce que l'agence doit faire, et ce qui se passe si elle ne fait rien */}
      {(subscription.status === 'PAST_DUE' ||
        subscription.status === 'EXPIRED' ||
        (subscription.status !== 'CANCELLED' && subscription.days_remaining <= 7)) && (
        <div
          role="status"
          className={cn(
            'flex flex-col gap-3 rounded-2xl border p-5 sm:flex-row sm:items-center sm:justify-between',
            subscription.status === 'PAST_DUE' || subscription.status === 'EXPIRED'
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-slate-200 bg-white text-slate-900'
          )}
        >
          <div className="text-sm leading-6">
            <p className="font-bold">
              {subscription.status === 'EXPIRED'
                ? 'Votre abonnement a expiré'
                : subscription.status === 'PAST_DUE'
                  ? 'Le paiement de votre abonnement est en retard'
                  : subscription.status === 'TRIAL'
                    ? 'Votre essai se termine bientôt'
                    : 'Votre abonnement arrive à échéance'}
            </p>
            <p>
              Réglez {formatPrice(subscription.price_monthly)} par virement, puis envoyez la référence du paiement à
              l’équipe ClickDrive : l’échéance est prolongée dès réception.
              {subscription.status === 'EXPIRED' &&
                ' Tant que l’abonnement n’est pas régularisé, la capacité de votre catalogue suit le palier de votre flotte actuelle.'}
            </p>
          </div>
          <a
            href={platformWhatsAppUrl(`Bonjour, voici la référence de mon paiement d’abonnement ClickDrive (${subscription.agency_name ?? 'mon agence'}) : `)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-ink px-4 text-sm font-bold text-white hover:bg-ink-hover"
          >
            Envoyer ma référence
          </a>
        </div>
      )}

      {/* Rassurance : le montant des locations revient entièrement à l'agence (modèle par abonnement) */}
      <div className="overflow-hidden rounded-2xl border border-emerald-200 bg-linear-to-r from-emerald-50/80 via-white to-teal-50/40 p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <h2 className={heading.block}>
                Vos gains locatifs vous reviennent en totalité
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-slate-600 max-w-2xl leading-relaxed">
                ClickDrive fonctionne avec un forfait mensuel fixe calculé selon la capacité de votre flotte.
                Rien n’est prélevé sur le montant payé par les clients : vous encaissez directement la totalité de vos locations.
              </p>
            </div>
          </div>
          <a
            href={platformWhatsAppUrl('Bonjour, je souhaite des informations sur les abonnements ClickDrive')}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition shadow-xs"
          >
            <HelpCircle className="h-3.5 w-3.5 text-slate-400" />
            Support agences WhatsApp
          </a>
        </div>
      </div>

      {/* Historique des règlements validés par ClickDrive */}
      {payments.length > 0 && (
        <div className="space-y-3">
          <h2 className={heading.block}>Vos derniers paiements</h2>
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {payments.map((payment) => (
              <li key={payment.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold text-slate-900">{payment.plan_name}</span>
                  <span className="block text-xs text-slate-500">
                    {new Date(payment.period_start).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} →{' '}
                    {new Date(payment.period_end).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}
                    {payment.payment_reference ? ` · Réf. ${payment.payment_reference}` : ''}
                  </span>
                </span>
                <span className="font-black tabular-nums text-slate-900">{formatPrice(payment.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Grille comparative des formules disponibles */}
      <div className="space-y-4">
        <div>
          <h2 className={heading.block}>
            Toutes les formules d’abonnement ClickDrive
          </h2>
          <p className="text-xs text-slate-500">
            Faites évoluer votre capacité en temps réel selon la croissance de votre parc automobile.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {plans.map((p) => {
            const isCurrent = p.slug === plan.slug;
            return (
              <div
                key={p.id}
                className={cn(
                  'relative flex flex-col justify-between rounded-2xl border p-5 transition-colors duration-base',
                  isCurrent
                    ? 'border-ink bg-white ring-1 ring-ink shadow-card'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                )}
              >
                {isCurrent && (
                  <span className="absolute -top-3 right-4 rounded-full bg-ink px-3 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-white shadow-xs">
                    Formule actuelle
                  </span>
                )}

                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-base font-black text-slate-900">{p.name}</span>
                    {p.badge && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                        {p.badge}
                      </span>
                    )}
                  </div>

                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-2xl font-black text-slate-900">{formatPrice(p.price_monthly)}</span>
                    <span className="text-xs text-slate-500">/ mois</span>
                  </div>

                  <p className="mt-1 text-xs font-semibold text-ink-tertiary">
                    {p.max_vehicles ? `Jusqu'à ${p.max_vehicles} véhicules` : 'Véhicules illimités'}
                  </p>

                  <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                    {p.features.map((feat, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-xs text-slate-600">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 mt-0.5" />
                        <span>{feat}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-6 pt-3 border-t border-slate-100">
                  {isCurrent ? (
                    <button
                      type="button"
                      disabled
                      className="w-full rounded-xl bg-slate-100 py-2 text-xs font-bold text-slate-400 cursor-default"
                    >
                      Formule en cours
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setModalOpen(true)}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 hover:text-[#02306B] transition"
                    >
                      Choisir cette formule
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Modal de changement de forfait */}
      <AgencySubscriptionModal
        agencyId={agencyId}
        subscription={subscription}
        plans={plans}
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        pendingChange={pendingChange}
        onRequested={setPendingChange}
      />
    </div>
  );
}
