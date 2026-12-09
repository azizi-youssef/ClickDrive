import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  denied: false,
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  rpcResult: { data: null as unknown, error: null as null | { message: string } },
}));

vi.mock('@/lib/auth/access-api', () => ({
  requirePlatformPermissionApi: async () => ({
    auth: mocks.denied ? null : { userId: 'admin' },
    denied: mocks.denied ? NextResponse.json({ success: false }, { status: 403 }) : null,
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      return mocks.rpcResult;
    },
  }),
}));

import { GET } from './route';

const get = (query = '') => GET(new NextRequest(`http://localhost/api/admin/customers${query}`));

beforeEach(() => {
  mocks.denied = false;
  mocks.rpcCalls = [];
  mocks.rpcResult = { data: { customers: [], total: 0, kpis: undefined }, error: null };
});

describe('GET /api/admin/customers', () => {
  it('refuse sans la permission customers.read, sans interroger la base', async () => {
    mocks.denied = true;
    expect((await get()).status).toBe(403);
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('délègue l’agrégation à la base avec la première page par défaut', async () => {
    await get();
    expect(mocks.rpcCalls).toEqual([
      { name: 'admin_customer_directory', args: { p_search: '', p_country: 'ALL', p_limit: 20, p_offset: 0 } },
    ]);
  });

  it('traduit page, taille, recherche et pays en paramètres de la fonction', async () => {
    await get('?page=3&pageSize=15&q=%20Sara%20&country=France');
    expect(mocks.rpcCalls[0]!.args).toEqual({ p_search: 'Sara', p_country: 'France', p_limit: 15, p_offset: 30 });
  });

  it('borne la taille de page et ignore les valeurs absurdes', async () => {
    await get('?page=-4&pageSize=100000');
    expect(mocks.rpcCalls[0]!.args).toMatchObject({ p_limit: 100, p_offset: 0 });
    await get('?page=abc&pageSize=0');
    expect(mocks.rpcCalls[1]!.args).toMatchObject({ p_limit: 20, p_offset: 0 });
  });

  it('renvoie la pagination, les clients et les indicateurs', async () => {
    mocks.rpcResult = {
      data: { customers: [{ id: 'a' }], total: 41, kpis: { totalCustomers: 41, repeatCustomers: 5, repeatRate: 12, averageSpendPerCustomer: 300, totalVolume: 12300 } },
      error: null,
    };
    const body = await (await get('?pageSize=20')).json();
    expect(body.success).toBe(true);
    expect(body.data.customers).toEqual([{ id: 'a' }]);
    expect(body.data.pagination).toEqual({ page: 1, pageSize: 20, total: 41, totalPages: 3 });
    expect(body.data.kpis.totalCustomers).toBe(41);
  });

  it('une erreur de base renvoie 500 sans exposer le message interne', async () => {
    mocks.rpcResult = { data: null, error: { message: 'relation "secret_table" does not exist' } };
    const response = await get();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('secret_table');
  });
});
