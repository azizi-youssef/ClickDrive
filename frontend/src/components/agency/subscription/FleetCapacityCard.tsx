'use client';

import React from 'react';
import {
  AlertTriangle,
  Sparkles,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { heading } from '@/lib/design/tokens';
import type { AgencySubscription } from '@/types';
import { ErrorBanner } from '@/components/agency/shell/Feedback';

interface Props {
  subscription: AgencySubscription | null;
  /** Type affiché sur la page : seul son quota colore l'alerte (les quotas voitures et motos sont indépendants) */
  vehicleType?: 'CAR' | 'MOTORCYCLE';
  /** Lecture en cours (un cadre d'attente tant qu'il n'y a encore rien à afficher) */
  loading?: boolean;
  /** La lecture de la formule a échoué : sans donnée, on le dit et on propose de réessayer */
  error?: boolean;
  onRetry?: () => void;
  onOpenUpgradeModal: () => void;
}

export function FleetCapacityCard({ subscription, vehicleType, loading, error, onRetry, onOpenUpgradeModal }: Props) {
  if (!subscription) {
    // Jamais de cadre d'attente indéfini : soit on charge, soit la lecture a échoué (message + réessayer),
    // soit il n'y a rien à montrer
    if (loading) {
      return (
        <div
          role="status"
          aria-label="Chargement de la capacité du parc"
          className="h-28 w-full animate-pulse rounded-2xl border border-slate-200 bg-slate-100 motion-reduce:animate-none"
        />
      );
    }
    if (error) {
      return <ErrorBanner message="La capacité de votre parc n’a pas pu être chargée." onRetry={onRetry} />;
    }
    return null;
  }

  const { plan, vehicle_capacity } = subscription;
  const isUnlimited = vehicle_capacity === null;
  const byType = subscription.vehicles_by_type;
  const fullByType = subscription.at_capacity_by_type;
  const is_at_capacity = vehicleType ? fullByType?.[vehicleType] ?? subscription.is_at_capacity : subscription.is_at_capacity;
  const fullNouns = fullByType ? ([fullByType.CAR && 'voitures', fullByType.MOTORCYCLE && 'motos'].filter(Boolean) as string[]) : [];
  const usage = byType && !isUnlimited ? `Voitures : ${byType.CAR} / ${vehicle_capacity} · Motos : ${byType.MOTORCYCLE} / ${vehicle_capacity}` : null;

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-2xl border p-5 sm:p-6 transition-colors duration-base',
        is_at_capacity
          ? 'border-brand-line bg-brand-soft shadow-xs'
          : 'border-line bg-white shadow-xs'
      )}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        
        {/* Left info */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-ink px-3 py-1 text-xs font-bold text-white shadow-xs">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Forfait {plan.name}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" />
Aucun prélèvement sur vos locations
            </span>
            {is_at_capacity && (
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-1 text-xs font-bold text-accent-text ring-1 ring-brand-line">
                <AlertTriangle className="h-3.5 w-3.5" />
                Capacité atteinte
              </span>
            )}
          </div>

          <div>
            <h2 className={heading.block}>
              Capacité du parc
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isUnlimited ? (
                'Votre concession bénéficie d’un quota illimité de véhicules actifs.'
              ) : is_at_capacity ? (
                <span className="text-red-700 font-semibold">
                  {fullNouns.length > 0 ? `Quota de ${fullNouns.join(' et de ')} atteint` : 'Limite atteinte'}
                  {usage ? ` (${usage}).` : '.'} Passez au palier supérieur pour en ajouter.
                </span>
              ) : (
                usage
                  ? `${usage}. Les quotas des voitures et des motos sont indépendants.`
                  : 'Votre formule dispose encore de capacité disponible pour de nouveaux véhicules.'
              )}
            </p>
          </div>
        </div>

        {/* Right action & progress */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 lg:min-w-85">
          
          {/* Upgrade button */}
          <button
            type="button"
            onClick={onOpenUpgradeModal}
            className={cn(
              'flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-bold transition-colors duration-fast shadow-xs cursor-pointer sm:min-h-0',
              is_at_capacity
                ? 'bg-action hover:bg-action-hover text-white'
                : 'bg-white hover:bg-neutral-soft text-ink border border-line-strong'
            )}
          >
            <span>{is_at_capacity ? 'Augmenter ma capacité' : "Changer de forfait"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>

        </div>

      </div>
    </div>
  );
}
