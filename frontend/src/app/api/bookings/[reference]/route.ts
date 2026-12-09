import { apiFail } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { bookingsService } from '@/lib/services/bookings.service';
import { authorizeBookingRead, redactBookingCustomerData } from '@/lib/auth/booking-access';
import { getServerAuth } from '@/lib/auth/server';

async function handleGet(
  _req: NextRequest,
  context: { params: Promise<{ reference: string }> }
) {
  try {
    const { reference } = await context.params;
    if (!reference) {
      return apiFail('Référence requise', 400);
    }

    const auth = await getServerAuth();
    if (!auth) {
      return apiFail('Authentification requise', 401);
    }

    const booking = await bookingsService.getBookingByReference(reference);
    if (!booking) {
      return apiFail('Réservation introuvable', 404);
    }

    const access = await authorizeBookingRead(auth, booking);
    if (!access.allowed) {
      return apiFail('Réservation introuvable', 404);
    }

    const visibleBooking = access.canReadCustomerData
      ? await bookingsService.getBookingByReference(reference, true)
      : redactBookingCustomerData(booking);

    if (!visibleBooking) {
      return apiFail('Réservation introuvable', 404);
    }

    const events = await bookingsService.getBookingEvents(booking.id, access.canReadCustomerData);
    const visibleEvents = access.canReadCustomerData
      ? events
      : events.map((event) => ({ ...event, metadata: undefined, actor_id: undefined }));

    return NextResponse.json({
      success: true,
      booking: { ...visibleBooking, events: visibleEvents },
    });
  } catch (error: unknown) {
    return serverError(error, '/api/bookings/[reference]');
  }
}

export const GET = withObservability('/api/bookings/[reference]', handleGet);
