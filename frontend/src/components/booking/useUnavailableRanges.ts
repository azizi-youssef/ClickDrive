'use client';

import { useCallback, useEffect, useState } from 'react';
import { calendarWindow, type DateRangeIso } from '@/lib/availability/ranges';

export type UnavailableRangesStatus = 'loading' | 'ready' | 'error';

export interface UnavailableRangesState {
  status: UnavailableRangesStatus;
  /** Jours déjà occupés (bornes incluses) ; vide tant que rien n'est chargé */
  ranges: DateRangeIso[];
  /** Dernier jour proposé par le calendrier */
  windowEnd: string;
  /** Recharge les jours occupés (ouverture du calendrier, nouvel essai) */
  reload: () => void;
}

/**
 * Jours déjà réservés d'un véhicule, pour les griser dans le calendrier de réservation.
 * Un échec au premier chargement donne l'état « error » (le calendrier reste utilisable : le serveur
 * re-vérifie la disponibilité à l'envoi) ; un échec ultérieur garde les derniers jours connus.
 * Rafraîchi au retour sur l'onglet : un autre client a pu réserver entre-temps.
 */
export function useUnavailableRanges(vehicleId: string, today: string): UnavailableRangesState {
  const { from, to } = calendarWindow(today);
  const [state, setState] = useState<{ status: UnavailableRangesStatus; ranges: DateRangeIso[] }>({ status: 'loading', ranges: [] });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    const load = async () => {
      try {
        const query = new URLSearchParams({ from, to });
        const response = await fetch(`/api/vehicles/${encodeURIComponent(vehicleId)}/unavailable-dates?${query}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.data?.ranges)) {
          throw new Error(result.error || 'Échec du chargement des jours réservés.');
        }
        if (active) setState({ status: 'ready', ranges: result.data.ranges as DateRangeIso[] });
      } catch {
        if (!active) return;
        setState((previous) => (previous.status === 'ready' ? previous : { status: 'error', ranges: [] }));
      }
    };

    void load();
    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [vehicleId, from, to, nonce]);

  const reload = useCallback(() => {
    setState((previous) => (previous.status === 'error' ? { status: 'loading', ranges: [] } : previous));
    setNonce((value) => value + 1);
  }, []);

  return { status: state.status, ranges: state.ranges, windowEnd: to, reload };
}
