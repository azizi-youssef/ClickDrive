'use client';

import { useEffect, useState } from 'react';
import type { RentalPeriod } from '@/lib/utils/date-only';

/**
 * Disponibilité d'une liste de véhicules sur une période : { identifiant : libre sur toute la période ? }.
 * Sert la pastille « Disponible / Indisponible pour ces dates » des cartes, avant que le visiteur n'ouvre la fiche.
 * Retourne null sans période, tant que la réponse n'est pas arrivée, ou si la vérification échoue : une carte
 * n'affiche alors rien, jamais « disponible » faute de réponse. Revérifié au retour sur l'onglet.
 */
export function useVehiclesAvailability(
  vehicleIds: readonly string[],
  period: RentalPeriod | null
): Record<string, boolean> | null {
  const ids = [...new Set(vehicleIds)].sort().join(',');
  const startDate = period?.startDate ?? '';
  const endDate = period?.endDate ?? '';
  const key = `${ids}|${startDate}|${endDate}`;
  const [result, setResult] = useState<{ key: string; available: Record<string, boolean> } | null>(null);

  useEffect(() => {
    if (!ids || !startDate || !endDate) return;
    let active = true;
    const controller = new AbortController();

    const load = async () => {
      try {
        const query = new URLSearchParams({ startDate, endDate, ids });
        const response = await fetch(`/api/vehicles/availability?${query}`, { cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (!response.ok || !body.success || typeof body.data?.available !== 'object') throw new Error('Disponibilité indisponible.');
        if (active) setResult({ key, available: body.data.available as Record<string, boolean> });
      } catch {
        if (active) setResult(null);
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
  }, [ids, startDate, endDate, key]);

  // Un résultat ne vaut que pour les mêmes véhicules et les mêmes dates
  return result && result.key === key ? result.available : null;
}
