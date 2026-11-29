import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, writesTo, type FakeCall } from '@/tests/support/fake-supabase';

/**
 * Filet de sécurité côté serveur : le calendrier grise les jours déjà réservés, mais seul le serveur fait foi.
 * Une demande sur des jours occupés est refusée AVANT toute écriture. Une demande reste « en attente » et ne bloque
 * rien : le dernier garde-fou est la contrainte d'exclusion de la base (23P01) à l'approbation par l'agence, déjà
 * couverte par bookings.agency-actions.spec.ts.
 */

const state = vi.hoisted(() => ({
  service: null as unknown,
  vehicle: null as unknown,
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => state.service,
  createAdminClient: async () => state.service,
  createPublicClient: () => null,
}));
vi.mock('@/lib/auth/server', () => ({
  hasAccessPermission: async () => false,
  getServerAuth: async () => null,
}));
vi.mock('./vehicles.service', () => ({
  vehiclesService: { getVehicleById: async () => state.vehicle },
}));

import { bookingsService } from './bookings.service';

const VEHICLE_ID = '11111111-1111-4111-8111-111111111111';
const AGENCY_ID = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';

const inDays = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const input = () => ({
  vehicleId: VEHICLE_ID,
  agencyId: AGENCY_ID,
  firstName: 'Youssef',
  lastName: 'Azizi',
  cin: 'S123456',
  phone: '+212661234567',
  country: 'Maroc',
  birthDate: '1995-04-12',
  licenseNumber: '04/987654',
  licenseExpiry: '2035-05-20',
  startDate: inDays(30),
  endDate: inDays(33),
  pickupTime: '10:00',
  dropoffTime: '10:00',
  deliveryType: 'AIRPORT' as const,
  pickupLocation: 'Aéroport Nador',
  dropoffLocation: 'Aéroport Nador',
  childSeat: false,
  additionalDriver: false,
});

let calls: FakeCall[] = [];

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-test-key');
  const fake = createFakeSupabase((call) => {
    if (call.table === 'bookings' && call.op === 'insert') {
      return { data: { id: 'b1', ...(call.payload as object) } };
    }
    return undefined;
  });
  state.service = fake.client;
  calls = fake.calls;
  state.vehicle = {
    id: VEHICLE_ID,
    agency_id: AGENCY_ID,
    published: true,
    brand: 'Dacia',
    model: 'Logan',
    daily_price: 300,
    vehicle_type: 'CAR',
    category: 'Économique',
    agency: { id: AGENCY_ID, duration_discounts: [], motorcycle_duration_discounts: [] },
  };
});

const stubAvailability = (status: 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN') =>
  vi
    .spyOn(bookingsService as unknown as { getAvailabilityStatus: () => Promise<string> }, 'getAvailabilityStatus')
    .mockResolvedValue(status);

describe('Demande de réservation — jours déjà réservés (côté serveur)', () => {
  it('période occupée (UNAVAILABLE) : refusée avant toute écriture, avec le drapeau de conflit', async () => {
    stubAvailability('UNAVAILABLE');
    const result = await bookingsService.createBookingRequest(input(), undefined, KEY);
    expect(result).toMatchObject({ success: false, availabilityConflict: true });
    expect(writesTo(calls, 'bookings')).toHaveLength(0);
  });

  it('disponibilité non vérifiable (UNKNOWN) : refusée aussi (jamais présumée libre), aucune écriture', async () => {
    stubAvailability('UNKNOWN');
    const result = await bookingsService.createBookingRequest(input(), undefined, KEY);
    expect(result).toMatchObject({ success: false, serviceUnavailable: true });
    expect(writesTo(calls, 'bookings')).toHaveLength(0);
  });

  it('période libre (AVAILABLE) : la demande est enregistrée', async () => {
    stubAvailability('AVAILABLE');
    const result = await bookingsService.createBookingRequest(input(), undefined, KEY);
    expect(result.success).toBe(true);
    expect(writesTo(calls, 'bookings').length).toBeGreaterThan(0);
  });
});
