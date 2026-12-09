import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { createAdminClient } from '@/lib/supabase/server';

export interface AdminCustomer {
  id: string;
  name: string;
  email: string;
  phone: string;
  cin: string;
  country: string;
  bookingCount: number;
  totalSpent: number;
  lastBookingDate: string;
  lastBookingRef: string;
  lastStatus: string;
  firstBookingDate: string;
  bookings: Array<{
    id: string;
    reference: string;
    vehicleName: string;
    startDate: string;
    endDate: string;
    totalPrice: number;
    status: string;
  }>;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

async function handleGet(request: NextRequest) {
  const gate = await requirePlatformPermissionApi('customers.read');
  if (gate.denied) return gate.denied;

  const supabase = await createAdminClient();
  if (!supabase) {
    return NextResponse.json({ success: false, error: 'Base de données indisponible' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get('q') || '').trim().slice(0, 100);
  const countryFilter = (searchParams.get('country') || 'ALL').slice(0, 60);
  const page = Math.min(Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1), 100_000);
  const pageSize = Math.min(Math.max(1, Number.parseInt(searchParams.get('pageSize') ?? '', 10) || DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);

  try {
    // Agrégation, recherche, indicateurs et pagination faites en base (migration 20261211000100) :
    // la route ne lit plus toutes les réservations de la plateforme.
    const { data, error } = await supabase.rpc('admin_customer_directory', {
      p_search: q,
      p_country: countryFilter,
      p_limit: pageSize,
      p_offset: (page - 1) * pageSize,
    });
    if (error) throw error;

    const result = (data ?? {}) as { customers?: AdminCustomer[]; total?: number; kpis?: Record<string, number> };
    const total = Number(result.total ?? 0);
    return NextResponse.json({
      success: true,
      data: {
        customers: result.customers ?? [],
        kpis: result.kpis ?? { totalCustomers: 0, repeatCustomers: 0, repeatRate: 0, averageSpendPerCustomer: 0, totalVolume: 0 },
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      },
    });
  } catch (err: unknown) {
    logger.error('admin_customers.directory_failed', { error: err });
    return NextResponse.json({ success: false, error: 'Impossible de charger les clients.' }, { status: 500 });
  }
}

export const GET = withObservability('/api/admin/customers', handleGet);
