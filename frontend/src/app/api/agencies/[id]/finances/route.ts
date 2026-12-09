import { apiFail } from '@/lib/api/response';
import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { serverError } from '@/lib/api/server-error';
import { createAdminClient } from '@/lib/supabase/server';
import { statsService } from '@/lib/services/stats.service';
import { subscriptionService } from '@/lib/services/subscription.service';

type RouteContext = { params: Promise<{ id: string }> };

/** Dernières réservations listées (les indicateurs, eux, portent sur toutes les réservations) */
const TRANSACTIONS_LIMIT = 500;

function failure(message: string, status: number) {
  return apiFail(message, status);
}

type TransactionRow = {
  id: string;
  booking_ref: string | null;
  reference: string | null;
  customer_name: string | null;
  total_price: number | string | null;
  status: string;
  created_at: string;
  vehicle: { brand?: string | null; model?: string | null } | { brand?: string | null; model?: string | null }[] | null;
};

async function handleGet(_request: NextRequest, context: RouteContext) {
  const { id: agencyId } = await context.params;
  const gate = await requireAgencyPermissionApi(agencyId, 'reports.read');
  if (gate.denied) return gate.denied;

  const supabase = await createAdminClient();
  if (!supabase) return failure('Service de base de données indisponible.', 503);

  try {
    // Indicateurs : agrégats en base, même définition du revenu que le tableau de bord (voir agency_finance_summary)
    const [summary, subscription, listing] = await Promise.all([
      statsService.getAgencyFinanceSummary(agencyId),
      subscriptionService.getAgencySubscription(agencyId),
      supabase
        .from('bookings')
        .select('id, booking_ref, reference, customer_name, total_price, status, created_at, vehicle:vehicles(brand, model)', { count: 'exact' })
        .eq('agency_id', agencyId)
        .order('created_at', { ascending: false })
        .limit(TRANSACTIONS_LIMIT),
    ]);
    if (listing.error) {
      logger.error('agency_finances.fetch_error', { error: listing.error });
      return failure('Impossible de charger les données financières.', 500);
    }

    const rows = (listing.data ?? []) as unknown as TransactionRow[];
    return NextResponse.json({
      success: true,
      data: {
        subscription,
        // Aucune commission (modèle par abonnement). Montants de réservations : aucun paiement n'est suivi.
        kpis: {
          revenue: summary.revenue,
          settledRevenue: summary.completedRevenue,
          pendingRevenue: summary.revenue - summary.completedRevenue,
          totalBookingsCount: summary.revenueBookings,
          completedBookingsCount: summary.completedBookings,
        },
        transactionsTotal: listing.count ?? rows.length,
        transactions: rows.map((row) => {
          const vehicle = Array.isArray(row.vehicle) ? row.vehicle[0] : row.vehicle;
          return {
            id: row.id,
            reference: row.reference || row.booking_ref || row.id,
            date: row.created_at,
            customerName: row.customer_name,
            vehicle: vehicle ? `${vehicle.brand ?? ''} ${vehicle.model ?? ''}`.trim() || 'Véhicule' : 'Véhicule',
            totalPrice: Number(row.total_price) || 0,
            status: row.status,
          };
        }),
      },
    });
  } catch (error) {
    return serverError(error, '/api/agencies/[id]/finances');
  }
}

export const GET = withObservability('/api/agencies/[id]/finances', handleGet);
