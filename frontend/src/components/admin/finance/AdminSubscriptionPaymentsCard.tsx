'use client';

import { useCallback, useEffect, useState } from 'react';
import { AdminCard, SectionHeader, TableWrapper, Th, Td, ErrorBanner, StatusBadge } from '@/components/admin/AdminUI';
import { formatPrice } from '@/lib/utils';
import type { SubscriptionPayment } from '@/types';

const KIND: Record<SubscriptionPayment['kind'], { label: string; variant: 'success' | 'info' | 'neutral' }> = {
  RENEWAL: { label: 'Renouvellement', variant: 'success' },
  PLAN_CHANGE: { label: 'Changement de formule', variant: 'info' },
  ADJUSTMENT: { label: 'Régularisation', variant: 'neutral' },
};

const dayFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const day = (value: string) => {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? value : dayFormat.format(date);
};

/** Registre des paiements d'abonnement : chaque règlement validé, avec sa référence et la période couverte */
export function AdminSubscriptionPaymentsCard({ refreshKey }: { refreshKey: number }) {
  const [payments, setPayments] = useState<SubscriptionPayment[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/subscription-payments?limit=30', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Registre indisponible');
      setPayments(Array.isArray(json.data) ? (json.data as SubscriptionPayment[]) : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registre indisponible');
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load, refreshKey]);

  return (
    <AdminCard noPadding>
      <div className="border-b border-slate-100 p-4 sm:p-5">
        <SectionHeader title="Registre des paiements d’abonnement" />
        <p className="mt-0.5 text-xs text-slate-500">Chaque règlement validé, avec sa référence et la période couverte.</p>
      </div>
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      <TableWrapper>
        <thead className="bg-slate-50">
          <tr>
            <Th>Date</Th>
            <Th>Agence</Th>
            <Th>Type</Th>
            <Th>Période</Th>
            <Th>Référence</Th>
            <Th className="text-right">Montant</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {payments === null && !error ? (
            <tr>
              <td colSpan={6} className="py-6 text-center text-xs text-slate-500">
                Chargement…
              </td>
            </tr>
          ) : payments && payments.length === 0 ? (
            <tr>
              <td colSpan={6} className="py-6 text-center text-xs text-slate-500">
                Aucun paiement enregistré. Utilisez « Gérer » sur un abonnement pour enregistrer un règlement.
              </td>
            </tr>
          ) : (
            payments?.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50/70">
                <Td>
                  <span className="whitespace-nowrap text-xs text-slate-600">{day(p.created_at)}</span>
                </Td>
                <Td>
                  <span className="text-sm font-semibold text-slate-900">{p.agency_name}</span>
                  <span className="block text-xs text-slate-500">{p.plan_name}</span>
                </Td>
                <Td>
                  <StatusBadge variant={KIND[p.kind].variant}>{KIND[p.kind].label}</StatusBadge>
                </Td>
                <Td>
                  <span className="whitespace-nowrap text-xs text-slate-600">
                    {day(p.period_start)} → {day(p.period_end)}
                  </span>
                </Td>
                <Td>
                  <span className="font-mono text-xs text-slate-700">{p.payment_reference ?? '—'}</span>
                </Td>
                <Td className="text-right">
                  <span className="text-sm font-black tabular-nums text-slate-900">{formatPrice(p.amount)}</span>
                </Td>
              </tr>
            ))
          )}
        </tbody>
      </TableWrapper>
    </AdminCard>
  );
}
