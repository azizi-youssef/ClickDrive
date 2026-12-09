import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, type FakeCall } from '@/tests/support/fake-supabase';

const state = vi.hoisted(() => ({ session: null as unknown, rows: [] as unknown[] }));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => state.session,
  createAdminClient: async () => state.session,
  createPublicClient: () => null,
}));
vi.mock('@/lib/auth/server', () => ({ hasAccessPermission: async () => false, getServerAuth: async () => null }));

import { BOOKING_LIST_MAX_PAGE_SIZE, BOOKING_LIST_PAGE_SIZE, bookingsService } from './bookings.service';

let calls: FakeCall[] = [];
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `b${i}`, vehicle: { brand: 'Dacia' } }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-test-key');
  const fake = createFakeSupabase((call) => (call.table === 'bookings' ? { data: state.rows } : undefined));
  state.session = fake.client;
  calls = fake.calls;
  state.rows = [];
});

const method = (name: string) => calls[0]!.filters.filter((filter) => filter.method === name).map((filter) => filter.args);

describe('bookingsService.getBookings — pagination', () => {
  it('par défaut : première page, tri stable (date puis identifiant), une ligne de plus lue pour détecter la suite', async () => {
    await bookingsService.getBookings({ agencyId: 'a1' });
    expect(method('order')).toEqual([['created_at', { ascending: false }], ['id', { ascending: false }]]);
    expect(method('range')).toEqual([[0, BOOKING_LIST_PAGE_SIZE]]);
  });

  it('calcule le décalage de la page demandée', async () => {
    await bookingsService.getBookings({}, false, { page: 3, pageSize: 50 });
    expect(method('range')).toEqual([[100, 150]]);
  });

  it('plafonne la taille de page et corrige les valeurs invalides', async () => {
    await bookingsService.getBookings({}, false, { page: 0, pageSize: 100000 });
    expect(method('range')).toEqual([[0, BOOKING_LIST_MAX_PAGE_SIZE]]);
  });

  it('hasMore est vrai quand la base renvoie plus que la page, et la page est tronquée', async () => {
    state.rows = rows(11);
    const result = await bookingsService.getBookings({}, false, { page: 1, pageSize: 10 });
    expect(result.bookings).toHaveLength(10);
    expect(result.hasMore).toBe(true);
  });

  it('hasMore est faux sur la dernière page', async () => {
    state.rows = rows(10);
    const result = await bookingsService.getBookings({}, false, { page: 1, pageSize: 10 });
    expect(result.bookings).toHaveLength(10);
    expect(result.hasMore).toBe(false);
  });
});
