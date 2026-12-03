import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => vi.fn());
vi.mock('@/lib/contracts/reconciliation.service', () => ({ runContractReconciliation: run }));
vi.mock('@/lib/api/server-error', () => ({
  serverError: () => new Response(JSON.stringify({ success: false }), { status: 500 }),
}));

import { GET } from './route';

const request = (authorization?: string) =>
  new NextRequest('http://localhost/api/cron/contracts-reconcile', { headers: authorization ? { authorization } : {} });

beforeEach(() => {
  run.mockReset();
  run.mockResolvedValue({ applied: false, healthy: true, unreferencedGenerated: 0, deletedGenerated: 0, unreferencedSigned: [], unreferencedTemplates: [], missingObjects: [] });
  vi.unstubAllEnvs();
});

describe('GET /api/cron/contracts-reconcile', () => {
  it('sans CRON_SECRET configuré : 503, rien n’est exécuté', async () => {
    vi.stubEnv('CRON_SECRET', '');
    expect((await GET(request('Bearer x'))).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it('jeton absent ou faux : 401, rien n’est exécuté', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret-value');
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request('Bearer autre'))).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it('simulation par défaut ; suppression seulement avec CONTRACTS_RECONCILE_ENABLED=true', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret-value');
    expect((await GET(request('Bearer s3cret-value'))).status).toBe(200);
    expect(run).toHaveBeenLastCalledWith({ apply: false });

    vi.stubEnv('CONTRACTS_RECONCILE_ENABLED', 'true');
    await GET(request('Bearer s3cret-value'));
    expect(run).toHaveBeenLastCalledWith({ apply: true });
  });
});
