'use client';

import { heading } from '@/lib/design/tokens';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { cn, formatPrice } from '@/lib/utils';
import {
  AlertCircle,
  ArrowLeft,
  Car,
  Check,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import type { SubscriptionPlan } from '@/types';
import { AdminShell } from '@/components/admin/AdminShell';
import { PlanCapacityEditor } from '@/components/admin/finance/PlanCapacityEditor';
import { planRangeLabel, planRangeWithScope } from '@/lib/subscription/plan-capacity';

/**
 * Abonnements des agences : seule source de revenus de ClickDrive. Aucune commission n'est prélevée
 * sur les locations (pas de taux à régler).
 */
export default function SubscriptionSettingsPage() {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SubscriptionPlan | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Simulateur de parc
  const [simulatedVehicleCount, setSimulatedVehicleCount] = useState<number>(8);

  // Chargement seul (aucun setState synchrone) : l'état initial est déjà « chargement en cours, sans erreur »
  const loadPlans = useCallback(async () => {
    try {
      const plansRes = await fetch('/api/subscriptions/plans');
      const plansData = await plansRes.json();
      if (!plansRes.ok || !plansData.success || !Array.isArray(plansData.data)) {
        throw new Error(plansData?.error || 'Impossible de charger les formules d’abonnement.');
      }
      setPlans(plansData.data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Impossible de charger les formules d’abonnement.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Rechargement demandé par l'utilisateur : repasse d'abord en « chargement »
  const fetchPlans = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    await loadPlans();
  }, [loadPlans]);

  useEffect(() => {
    // Le chargement initial passe par une promesse : aucun setState synchrone dans l'effet
    void Promise.resolve().then(loadPlans);
  }, [loadPlans]);

  // Trouver le palier correspondant à la simulation
  const recommendedPlan =
    plans.find((p) => {
      if (p.max_vehicles === null) return simulatedVehicleCount >= p.min_vehicles;
      return simulatedVehicleCount >= p.min_vehicles && simulatedVehicleCount <= p.max_vehicles;
    }) || plans[0];

  return (
    <AdminShell
      title="Abonnements & Monétisation"
      subtitle="Forfaits mensuels des agences selon la capacité de leur flotte."
    >
      <div className="mx-auto w-full max-w-6xl space-y-6">
        {/* Barre contextuelle : retour aux paramètres + statut du modèle */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/admin/settings"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-white hover:text-ink sm:min-h-9"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Retour aux paramètres</span>
          </Link>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            Modèle actif : abonnement mensuel · 0 % commission
          </span>
        </div>

        {/* Bannière d'introduction */}
        <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-card sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ink text-white shadow-xs">
                <Car className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg font-extrabold tracking-tight text-ink sm:text-xl">
                  Grille tarifaire par capacité de flotte
                </h2>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500 sm:text-sm">
                  Les agences paient un abonnement mensuel calculé sur leur nombre maximal de véhicules ; le quota de la formule vaut séparément pour les voitures et pour les motos. Le montant des locations leur revient entièrement.
                </p>
              </div>
            </div>
            {plans.length > 0 && (
              <span className="self-start rounded-lg bg-canvas px-3 py-1.5 text-xs font-semibold text-slate-600 sm:self-center">
                {plans.length} formules configurées
              </span>
            )}
          </div>
        </section>

        {notice && (
          <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">
            {notice}
          </p>
        )}

        {loadError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            <span className="flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loadError}
            </span>
            <button
              type="button"
              onClick={() => void fetchPlans()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Réessayer
            </button>
          </div>
        )}

        {/* Section 1 : Grille des Paliers d'Abonnement */}
        <section aria-label="Grille tarifaire des abonnements">
          {loading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white p-6">
                  <div className="h-5 w-24 rounded bg-slate-100" />
                  <div className="mt-3 h-8 w-32 rounded bg-slate-100" />
                  <div className="mt-4 h-10 w-full rounded-xl bg-slate-100" />
                  <div className="mt-5 space-y-2">
                    <div className="h-3 w-5/6 rounded bg-slate-100" />
                    <div className="h-3 w-4/6 rounded bg-slate-100" />
                    <div className="h-3 w-3/4 rounded bg-slate-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
              {plans.map((plan) => {
                const isHighlighted = Boolean(plan.badge);
                return (
                  <article
                    key={plan.id}
                    className={cn(
                      'relative flex flex-col justify-between rounded-2xl border bg-white p-5 shadow-card transition-all sm:p-6',
                      isHighlighted
                        ? 'border-brand/40 ring-1 ring-brand/15 hover:shadow-md'
                        : 'border-slate-200/80 hover:border-slate-300 hover:shadow-md'
                    )}
                  >
                    {plan.badge && (
                      <div className="absolute -top-3 start-5">
                        <span className="rounded-full bg-action px-3 py-0.5 text-[11px] font-bold text-white shadow-xs">
                          {plan.badge}
                        </span>
                      </div>
                    )}

                    <div>
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className={heading.block}>{plan.name}</h3>
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          {plan.slug}
                        </span>
                      </div>

                      <div className="mt-3 flex items-baseline gap-1">
                        <span className="text-3xl font-black tracking-tight text-ink tabular-nums">
                          {formatPrice(plan.price_monthly)}
                        </span>
                        <span className="text-xs font-semibold text-slate-500">/ mois</span>
                      </div>

                      <div className="mt-4 rounded-xl border border-slate-200/80 bg-canvas px-3 py-2 text-xs font-semibold text-ink">
                        {plan.max_vehicles === null
                          ? `Capacité illimitée (${plan.min_vehicles}+ véh.)`
                          : planRangeWithScope(plan)}
                      </div>

                      <ul className="mt-4 space-y-2 text-xs text-slate-600">
                        {plan.features.map((feat, idx) => (
                          <li key={idx} className="flex items-start gap-2 leading-snug">
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="mt-6 border-t border-slate-100 pt-3.5">
                      <p className="text-[11px] font-medium text-slate-500">
                        {plan.max_vehicles !== null
                          ? `Blocage automatique dès ${plan.max_vehicles + 1} véhicules pour un même type (voiture ou moto)`
                          : 'Aucun plafond de flotte'}
                      </p>
                      {plan.max_vehicles !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            setNotice(null);
                            setEditing(plan);
                          }}
                          aria-label={`Modifier la capacité de la formule ${plan.name}`}
                          className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-ink transition-colors hover:border-slate-300 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 sm:min-h-9"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                          Modifier la capacité
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {editing && (
          <PlanCapacityEditor
            plan={editing}
            nextPlan={plans[plans.findIndex((p) => p.id === editing.id) + 1]}
            onClose={() => setEditing(null)}
            onDone={(updated, message) => {
              setPlans(updated);
              setEditing(null);
              setNotice(message);
            }}
          />
        )}

        {/* Section 2 : Simulateur de palier */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card sm:p-6">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-canvas text-ink">
              <TrendingUp className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className={heading.block}>
                Simulateur de palier selon la flotte de l’agence
              </h3>
              <p className="text-xs text-slate-500">
                Ajustez le nombre de véhicules pour vérifier la formule attribuée et son tarif mensuel.
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 items-center gap-6 lg:grid-cols-3">
            <div className="space-y-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label htmlFor="simulated-vehicle-count" className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Nombre de véhicules de la concession
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Diminuer le nombre de véhicules"
                    onClick={() => setSimulatedVehicleCount((v) => Math.max(1, v - 1))}
                    disabled={simulatedVehicleCount <= 1}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-ink hover:bg-canvas disabled:opacity-40 sm:h-9 sm:w-9"
                  >
                    <Minus className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="min-w-28 text-center text-xl font-black text-ink tabular-nums sm:text-2xl">
                    {simulatedVehicleCount} véh.
                  </span>
                  <button
                    type="button"
                    aria-label="Augmenter le nombre de véhicules"
                    onClick={() => setSimulatedVehicleCount((v) => Math.min(50, v + 1))}
                    disabled={simulatedVehicleCount >= 50}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-ink hover:bg-canvas disabled:opacity-40 sm:h-9 sm:w-9"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <input
                id="simulated-vehicle-count"
                type="range"
                min="1"
                max="50"
                value={simulatedVehicleCount}
                onChange={(e) => setSimulatedVehicleCount(Number(e.target.value))}
                className="h-2.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-200 accent-brand"
              />

              {plans.length > 0 && (
                <div className="flex flex-wrap justify-between gap-2 text-[11px] font-semibold text-slate-500">
                  {plans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSimulatedVehicleCount(Math.min(50, p.min_vehicles))}
                      className={cn(
                        'rounded-md px-1.5 py-0.5 transition-colors hover:bg-canvas hover:text-ink',
                        recommendedPlan?.id === p.id && 'bg-canvas font-bold text-ink'
                      )}
                    >
                      {p.max_vehicles === null ? `${p.min_vehicles}+ véh.` : `${p.min_vehicles}–${p.max_vehicles} véh.`} ({p.name})
                    </button>
                  ))}
                </div>
              )}
            </div>

            {recommendedPlan && (
              <div className="rounded-2xl bg-ink p-5 text-center text-white shadow-sm">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  Palier assigné automatiquement
                </span>
                <p className="mt-1.5 text-xl font-extrabold">
                  Formule {recommendedPlan.name}
                </p>
                <p className="mt-1 text-2xl font-black tabular-nums">
                  {formatPrice(recommendedPlan.price_monthly)}
                  <span className="text-xs font-normal text-slate-300"> / mois</span>
                </p>
                <p className="mt-2 text-xs text-slate-300">
                  {recommendedPlan.max_vehicles === null
                    ? `À partir de ${recommendedPlan.min_vehicles} véhicules`
                    : `Couvre ${planRangeLabel(recommendedPlan).replace(/^D/, 'd')}`}
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </AdminShell>
  );
}
