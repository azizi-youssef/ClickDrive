import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Filter = [string, unknown];

const mocks = vi.hoisted(() => ({ filters: [] as Filter[], rows: [] as Array<Record<string, unknown>> }));

vi.mock('@/lib/auth/access-api', () => ({
  requireAgencyPermissionApi: async () => ({ auth: { userId: 'u1' }, denied: null }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: async () => ({
    rpc: async () => ({ data: null, error: null }),
    from: () => ({
      select: () => {
        const record = (kind: string) => (...args: unknown[]) => {
          mocks.filters.push([kind, args]);
          return chain;
        };
        const chain: Record<string, unknown> = {
          eq: record('eq'),
          in: record('in'),
          or: record('or'),
          gte: record('gte'),
          order: () => chain,
          limit: async () => ({ data: mocks.rows, error: null }),
        };
        return chain;
      },
    }),
  }),
}));

import { GET } from './route';

const call = (tab: string) =>
  GET(new NextRequest(`http://localhost/api/agencies/ag-1/rentals?tab=${tab}`), { params: Promise.resolve({ id: 'ag-1' }) });

beforeEach(() => {
  mocks.filters = [];
  mocks.rows = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2028-02-10T12:00:00Z'));
});

describe('GET /api/agencies/[id]/rentals', () => {
  it('ne coupe plus les locations en cours dont le retour est dépassé', async () => {
    await call('returns');
    const orFilter = mocks.filters.find(([kind]) => kind === 'or');
    expect(orFilter?.[1]).toEqual(['end_date.gte.2028-02-10,status.in.(ACTIVE,RENTED)']);
    expect(mocks.filters.some(([kind]) => kind === 'gte')).toBe(false);
  });

  it('une location en cours terminée hier est marquée en retard', async () => {
    mocks.rows = [{ id: 'b1', status: 'ACTIVE', start_date: '2026-07-01', end_date: '2028-02-09', vehicle: null }];
    const body = await (await call('returns')).json();
    expect(body.data[0]).toMatchObject({ isOverdueReturn: true });
  });

  it('le jour courant est celui du Maroc : 00:30 à Casablanca = lendemain', async () => {
    vi.setSystemTime(new Date('2026-06-30T23:30:00Z'));
    mocks.rows = [{ id: 'b2', status: 'CONFIRMED', start_date: '2026-07-01', end_date: '2028-02-04', vehicle: null }];
    const body = await (await call('pickups')).json();
    expect(body.data[0]).toMatchObject({ isPickupToday: true });
    expect(mocks.filters.find(([kind]) => kind === 'or')?.[1]).toEqual(['end_date.gte.2026-07-01,status.in.(ACTIVE,RENTED)']);
  });
});
