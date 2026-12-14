'use client';

import React, { useId, useState } from 'react';
import { AnimatePresence, MotionConfig, motion, type Variants } from 'framer-motion';
import { X, Check, ArrowRight, Loader2, AlertCircle, Car } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { useModalDialog } from '@/lib/a11y/useModalDialog';
import type { AgencySubscription, PlanChangeRequest, SubscriptionPlan } from '@/types';
import { VEHICLE_SCOPE, planRangeLabel } from '@/lib/subscription/plan-capacity';

interface Props {
  agencyId: string;
  subscription: AgencySubscription;
  plans: SubscriptionPlan[];
  isOpen: boolean;
  onClose: () => void;
  /** Demande enregistrée : la formule actuelle reste active jusqu'au paiement */
  onRequested: (request: PlanChangeRequest) => void;
  /** Demande déjà en attente : une seule à la fois */
  pendingChange?: PlanChangeRequest | null;
}

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

/*
 * Animations : uniquement transform et opacité (aucun déplacement de mise en page), 180 à 240 ms.
 * MotionConfig reducedMotion="user" : avec « réduire les animations », les mouvements sont supprimés
 * et seuls les fondus subsistent.
 */
const EASE = [0.16, 1, 0.3, 1] as const;

const overlayMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.2 },
};

const panelMotion = {
  initial: { opacity: 0, scale: 0.97, y: 8 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.98, y: 4 },
  transition: { duration: 0.24, ease: EASE },
};

const headerReveal = (delay: number) => ({
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.22, ease: EASE, delay },
});

/** Cartes : apparition en cascade, puis leurs fonctionnalités et leur pastille */
const listVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.04, delayChildren: 0.06 } },
};
const cardVariants: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE, staggerChildren: 0.025, delayChildren: 0.06 } },
};
const itemVariants: Variants = {
  hidden: { opacity: 0, y: 4 },
  show: { opacity: 1, y: 0, transition: { duration: 0.18, ease: EASE } },
};
const chipVariants: Variants = {
  hidden: { opacity: 0, scale: 0.92 },
  show: { opacity: 1, scale: 1, transition: { duration: 0.18, ease: EASE } },
};

const TAP = { scale: 0.97 };

export function AgencySubscriptionModal({
  agencyId,
  subscription,
  plans,
  isOpen,
  onClose,
  onRequested,
  pendingChange = null,
}: Props) {
  const [selectedPlanSlug, setSelectedPlanSlug] = useState<string>(subscription.plan.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const panelRef = useModalDialog<HTMLDivElement>(isOpen, { onClose, closeDisabled: busy });

  const currentSlug = subscription.plan.slug;
  const currentVehicleCount = subscription.current_vehicles_count;
  const selectedPlan = plans.find((plan) => plan.slug === selectedPlanSlug);
  const isSameAsCurrent = selectedPlanSlug === currentSlug;

  const handleUpgrade = async () => {
    if (selectedPlanSlug === currentSlug) {
      onClose();
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const res = await fetch(`/api/agencies/${agencyId}/subscription`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planSlug: selectedPlanSlug }),
      });

      const json = await res.json();
      if (!res.ok || !json.success || !json.pendingChange) {
        throw new Error(json.error || 'La demande de changement n’a pas pu être envoyée.');
      }

      onRequested(json.pendingChange);
      onClose();
    } catch (err: unknown) {
      setError((err instanceof Error ? err.message : '') || 'Une erreur est survenue.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {isOpen && (
          <motion.div
            {...overlayMotion}
            className="fixed inset-0 z-50 flex items-end justify-center bg-ink/70 backdrop-blur-sm sm:items-center sm:p-6"
          >
            <motion.div
              {...panelMotion}
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              // Colonne à trois zones : en-tête et pied fixes, seules les cartes défilent (rien n'est masqué par le pied)
              className="flex max-h-dvh w-full max-w-6xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl outline-none sm:max-h-[min(92dvh,56rem)] sm:rounded-2xl"
            >
              {/* En-tête compact, graphite : titre blanc, forfait et flotte lisibles d'un coup d'œil */}
              <header className="flex-none bg-action px-4 pb-4 pt-4 text-white sm:px-6 sm:pb-5 sm:pt-5">
                <div className="flex items-start justify-between gap-4">
                  <motion.div className="min-w-0" {...headerReveal(0.06)}>
                    <p className="text-overline font-semibold uppercase tracking-[0.08em] text-white/90">
                      Abonnement mensuel concessionnaire
                    </p>
                    <h2 id={titleId} className="mt-1 text-lg font-extrabold leading-tight tracking-tight text-white sm:text-2xl">
                      Gérez votre capacité de flotte ClickDrive
                    </h2>
                  </motion.div>
                  <motion.button
                    type="button"
                    onClick={onClose}
                    disabled={busy}
                    aria-label="Fermer"
                    whileTap={TAP}
                    className={cn(
                      '-me-2 -mt-1 inline-flex h-11 w-11 flex-none items-center justify-center rounded-full text-white/90 transition-colors duration-fast hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'
                    )}
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </motion.button>
                </div>

                <motion.p className="mt-2 max-w-2xl text-meta text-white/90 sm:text-support" {...headerReveal(0.12)}>
                  Abonnement calculé en fonction de la taille de votre parc (voitures et motos confondues).{' '}
                  <strong className="font-semibold text-white">Le montant de vos locations vous revient entièrement.</strong>
                </motion.p>

                <motion.dl className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-label" {...headerReveal(0.16)}>
                  <div className="flex items-center gap-2">
                    <dt className="inline-flex items-center gap-1.5 text-white/90">
                      <Car className="h-4 w-4" aria-hidden="true" />
                      Flotte actuelle
                    </dt>
                    <dd className="font-bold text-white">
                      {currentVehicleCount} véhicule{currentVehicleCount > 1 ? 's' : ''}
                    </dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <dt className="text-white/90">Forfait actuel</dt>
                    <dd className="rounded-full bg-white/20 px-2.5 py-0.5 font-bold text-white">{subscription.plan.name}</dd>
                  </div>
                </motion.dl>
              </header>

              {/* Cartes : seule zone qui défile */}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-canvas px-4 py-4 sm:px-6 sm:py-6">
                {error && (
                  <div
                    role="alert"
                    className="mb-4 flex items-start gap-2 rounded-xl border border-danger-line bg-danger-soft p-3 text-label font-medium text-danger"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}

                <motion.ul
                  role="radiogroup"
                  aria-label="Formules d’abonnement"
                  variants={listVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-4"
                >
                  {plans.map((plan) => {
                    const isCurrent = plan.slug === currentSlug;
                    const isSelected = plan.slug === selectedPlanSlug;
                    const isRecommended = plan.is_popular && !isCurrent;
                    const isTooSmall = plan.max_vehicles !== null && plan.max_vehicles < currentVehicleCount;

                    return (
                      <motion.li
                        key={plan.id}
                        variants={cardVariants}
                        // Survol : légère élévation (transform), jamais de changement de taille
                        whileHover={isTooSmall ? undefined : { y: -2, transition: { duration: 0.18, ease: EASE } }}
                        className="flex"
                      >
                        <div
                          onClick={() => {
                            if (!isTooSmall) setSelectedPlanSlug(plan.slug);
                          }}
                          className={cn(
                            // Bordure, anneau et ombre en fondu : la sélection change sans saccade
                            'relative flex w-full flex-col rounded-2xl border bg-white p-4 transition-[border-color,box-shadow,background-color] duration-base sm:p-5',
                            isTooSmall
                              ? 'cursor-not-allowed border-line bg-neutral-soft'
                              : 'cursor-pointer hover:shadow-card',
                            isSelected
                              ? 'border-ink shadow-card ring-1 ring-ink'
                              : isRecommended
                                ? 'border-brand-line hover:border-brand'
                                : !isTooSmall && 'border-line hover:border-line-strong'
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-title font-extrabold text-ink">{plan.name}</h3>
                            {isCurrent ? (
                              <motion.span variants={chipVariants} className="flex-none rounded-full bg-ink px-2 py-0.5 text-meta font-bold text-white">
                                Actuel
                              </motion.span>
                            ) : null}
                          </div>

                          {plan.badge && (
                            <motion.p
                              variants={chipVariants}
                              className={cn(
                                'mt-1 origin-left text-meta font-semibold',
                                isRecommended ? 'text-accent-text' : 'text-ink-secondary'
                              )}
                            >
                              {plan.badge}
                            </motion.p>
                          )}

                          <p className="mt-3 flex items-baseline gap-1 whitespace-nowrap">
                            <span className="text-3xl font-black tabular-nums leading-none text-ink">
                              {formatPrice(plan.price_monthly)}
                            </span>
                            <span className="text-label font-medium text-ink-secondary">/ mois</span>
                          </p>

                          <p className="mt-2 text-label text-ink-tertiary">
                            Capacité :{' '}
                            <strong className="whitespace-nowrap font-bold text-ink">
                              {plan.max_vehicles === null ? 'Sur devis' : `${planRangeLabel(plan)} (${VEHICLE_SCOPE})`}
                            </strong>
                          </p>

                          <ul className="mt-4 space-y-2 border-t border-line pt-4 text-label text-ink-tertiary">
                            {plan.features.map((feature, index) => (
                              <motion.li key={index} variants={itemVariants} className="flex items-start gap-2 leading-snug">
                                <Check className="mt-0.5 h-3.5 w-3.5 flex-none text-success" aria-hidden="true" />
                                <span className="min-w-0">{feature}</span>
                              </motion.li>
                            ))}
                          </ul>

                          <div className="mt-auto pt-4">
                            {isTooSmall ? (
                              <p className="rounded-lg bg-warning-soft px-3 py-2 text-center text-meta font-semibold text-warning">
                                Flotte actuelle trop grande ({currentVehicleCount} véh.)
                              </p>
                            ) : (
                              <motion.button
                                type="button"
                                role="radio"
                                whileTap={TAP}
                                aria-checked={isSelected}
                                data-autofocus={isSelected ? '' : undefined}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedPlanSlug(plan.slug);
                                }}
                                className={cn(
                                  'inline-flex min-h-11 w-full items-center justify-center rounded-xl text-label font-bold transition-colors duration-fast',
                                  focusRing,
                                  isSelected ? 'bg-ink text-white' : 'border border-line bg-white text-ink hover:border-line-strong hover:bg-neutral-soft'
                                )}
                              >
                                {isCurrent ? 'Forfait actif' : isSelected ? 'Sélectionné' : 'Choisir ce palier'}
                              </motion.button>
                            )}
                          </div>
                        </div>
                      </motion.li>
                    );
                  })}
                </motion.ul>
              </div>

              {/* Pied fixe : message court, fermer, action principale selon la formule choisie */}
              <footer className="flex-none border-t border-line bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6 sm:py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                  <p className="text-meta text-ink-secondary sm:max-w-md sm:text-label">
                    {pendingChange
                      ? `Une demande vers la formule ${pendingChange.requested_plan.name} attend déjà son paiement.`
                      : 'Effectif dès réception du paiement. Votre formule actuelle reste active d’ici là.'}
                  </p>

                  <div className="flex items-center gap-3 sm:flex-none">
                    <motion.button
                      type="button"
                      onClick={onClose}
                      disabled={busy}
                      whileTap={TAP}
                      className={cn(
                        'inline-flex min-h-11 flex-none items-center justify-center rounded-xl border border-line bg-white px-4 text-label font-semibold text-ink transition-colors duration-fast hover:border-line-strong hover:bg-neutral-soft disabled:opacity-50',
                        focusRing
                      )}
                    >
                      Fermer
                    </motion.button>

                    <motion.button
                      type="button"
                      onClick={handleUpgrade}
                      disabled={busy || isSameAsCurrent || Boolean(pendingChange)}
                      whileHover={busy || isSameAsCurrent || pendingChange ? undefined : { y: -1 }}
                      whileTap={busy || isSameAsCurrent || pendingChange ? undefined : TAP}
                      className={cn(
                        'inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-action px-5 text-label font-bold text-white transition-colors duration-fast hover:bg-action-hover disabled:cursor-not-allowed disabled:bg-neutral-soft disabled:text-ink-secondary sm:flex-none',
                        focusRing
                      )}
                    >
                      {busy ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          <span>Envoi…</span>
                        </>
                      ) : isSameAsCurrent || !selectedPlan ? (
                        <span>Forfait actuel</span>
                      ) : (
                        <>
                          <span className="truncate">Demander la formule {selectedPlan.name}</span>
                          <ArrowRight className="h-4 w-4 flex-none rtl:rotate-180" aria-hidden="true" />
                        </>
                      )}
                    </motion.button>
                  </div>
                </div>
              </footer>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
