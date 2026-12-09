import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { primaryImageUrl, type VehicleImageRow } from '@/lib/api/vehicle-media';
import { moroccoToday } from '@/lib/date/morocco';
import { NextRequest, NextResponse } from 'next/server';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { createAdminClient } from '@/lib/supabase/server';

type RouteContext = { params: Promise<{ id: string }> };

/** Statuts par onglet : départs (prêts à partir), retours et en cours (sur la route), tout ce qui concerne le terrain */
const TAB_STATUSES: Record<string, string[]> = {
  pickups: ['CONFIRMED', 'APPROVED', 'READY_FOR_PICKUP'],
  returns: ['ACTIVE', 'RENTED'],
  active: ['ACTIVE'],
  all: ['CONFIRMED', 'APPROVED', 'READY_FOR_PICKUP', 'ACTIVE', 'COMPLETED'],
};

function failure(message: string, status: number) {
  return NextResponse.json({ success: false, error: message }, { status });
}

async function handleGet(request: NextRequest, context: RouteContext) {
  const { id: agencyId } = await context.params;
  const gate = await requireAgencyPermissionApi(agencyId, 'bookings.read');
  if (gate.denied) return gate.denied;

  const params = request.nextUrl.searchParams;
  const tab = params.get('tab') || 'all'; // 'pickups', 'returns', 'active', 'all'
  const today = moroccoToday();

  const supabase = await createAdminClient();
  if (!supabase) return failure('Service de base de données indisponible.', 503);

  await supabase.rpc('expire_completed_bookings');

  const query = supabase
    .from('bookings')
    .select(
      'id, booking_ref, reference, customer_name, customer_phone, customer_email, cin, start_date, end_date, pickup_time, dropoff_time, status, total_price, deposit_amount, delivery_type, flight_number, vehicle:vehicles(id, brand, model, license_plate, unit_number, mileage, images:vehicle_images(url, is_primary))'
    )
    .eq('agency_id', agencyId)
    // Les locations en cours dont le retour est dépassé restent affichées : c'est le cas le plus urgent
    .or(`end_date.gte.${today},status.in.(ACTIVE,RENTED)`)
    .in('status', TAB_STATUSES[tab] ?? TAB_STATUSES.all!)
    .order('start_date', { ascending: true });

  const { data, error } = await query.limit(100);
  if (error) {
    logger.error('agency_rentals.fetch_error', { error });
    return failure('Impossible de charger les départs et retours.', 500);
  }

  const rentals = (data ?? []).map((row) => {
    const v = Array.isArray(row.vehicle) ? row.vehicle[0] : row.vehicle;
    const mainImage = v ? primaryImageUrl(v.images as VehicleImageRow[] | null) : null;

    const isPickupToday = row.start_date === today;
    const isReturnToday = row.end_date === today;
    const isOverdueReturn = row.end_date < today && row.status === 'ACTIVE';

    return {
      ...row,
      vehicle: v ? {
        id: v.id,
        brand: v.brand,
        model: v.model,
        licensePlate: v.license_plate,
        unitNumber: v.unit_number,
        currentMileage: v.mileage,
        mainImage,
      } : null,
      isPickupToday,
      isReturnToday,
      isOverdueReturn,
    };
  });

  return NextResponse.json({
    success: true,
    data: rentals,
  });
}

export const GET = withObservability('/api/agencies/[id]/rentals', handleGet);
