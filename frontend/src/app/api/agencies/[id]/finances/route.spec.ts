import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  denied: false,
  rows: [] as Array<Record<string, unknown>>,
  count: 0,
  limit: 0,
}));

vi.mock('@/lib/auth/access-api', () => ({
  requireAgencyPermissionApi: async () => ({ denied: mocks.denied ? NextResponse.json({ success: false }, { status: 403 }) : null }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: async () => ({
    from: () => ({
      select: () => {
        const chain: Record<string, unknown> = {
          eq: () => chain,
          order: () => chain,
          limit: async (value: number) => {
            mocks.limit = value;
            return { data: mocks.rows, error: null, count: mocks.count };
          },
        };
        return chain;
      },
    }),
  }),
}));
vi.mock('@/lib/services/stats.service', () => ({
  statsService: { getAgencyFinanceSummary: async () => ({ revenue: 24000, completedRevenue: 18000, revenueBookings: 4, completedBookings: 3 }) },
}));
vi.mock('@/lib/services/subscription.service', () => ({ subscriptionService: { getAgencySubscription: async () => null } }));
vi.mock('@/lib/api/server-error', () => ({ serverError: () => new Response('{}', { status: 500 }) }));

import { GET } from './route';

const call = () => GET(new NextRequest('http://localhost/api/agencies/ag-1/finances'), { params: Promise.resolve({ id: 'ag-1' }) });

beforeEach(() => {
  mocks.denied = false;
  mocks.rows = [];
  mocks.count = 0;
  mocks.limit = 0;
});

describe('GET /api/agencies/[id]/finances', () => {
  it('refusé sans le droit reports.read', async () => {
    mocks.denied = true;
    expect((await call()).status).toBe(403);
  });

  it('indicateurs issus de la base (même définition que le tableau de bord)', async () => {
    const body = await (await call()).json();
    expect(body.data.kpis).toEqual({ revenue: 24000, settledRevenue: 18000, pendingRevenue: 6000, totalBookingsCount: 4, completedBookingsCount: 3 });
  });

  it('liste plafonnée à 500 lignes, avec signalement de la troncature', async () => {
    mocks.rows = [
      { id: 'b1', booking_ref: 'CD-1', reference: null, customer_name: 'A', total_price: '900', status: 'COMPLETED', created_at: '2028-02-01T10:00:00Z', vehicle: { brand: 'Dacia', model: 'Logan' } },
    ];
    mocks.count = 1200;
    const body = await (await call()).json();
    expect(mocks.limit).toBe(500);
    expect(body.data.transactionsTotal).toBe(1200);
    expect(body.data.transactions[0]).toMatchObject({ reference: 'CD-1', vehicle: 'Dacia Logan', totalPrice: 900 });
  });
});
