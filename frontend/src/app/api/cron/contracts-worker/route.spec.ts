import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => vi.fn());
vi.mock('@/lib/contracts/queue.service', () => ({ queueService: { runWorker: run } }));
vi.mock('@/lib/api/server-error', () => ({
  serverError: () => new Response(JSON.stringify({ success: false }), { status: 500 }),
}));

import { GET } from './route';

const request = (authorization?: string) =>
  new NextRequest('http://localhost/api/cron/contracts-worker', { headers: authorization ? { authorization } : {} });

beforeEach(() => {
  run.mockReset();
  run.mockResolvedValue({ healthy: true });
  vi.unstubAllEnvs();
});

describe('GET /api/cron/contracts-worker', () => {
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

  it('jeton valide : exécute et renvoie le rapport en 200', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret-value');
    const response = await GET(request('Bearer s3cret-value'));
    expect(response.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({ success: true });
  });
});
