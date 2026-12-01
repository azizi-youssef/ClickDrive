import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  calls: [] as Array<{ enabled: boolean; appUrl: string }>,
}));

vi.mock('@/lib/subscriptions/lifecycle-runner', () => ({
  runSubscriptionLifecycle: async (options: { enabled: boolean; appUrl: string }) => {
    mocks.calls.push(options);
    return { enabled: options.enabled, lifecycle: {}, remindersDue: 0, remindersSent: 0, remindersSkipped: 0, failures: 0 };
  },
}));

import { GET } from './route';

const call = (token?: string) =>
  GET(new NextRequest('http://localhost/api/cron/subscriptions', { headers: token ? { authorization: `Bearer ${token}` } : {} }));

beforeEach(() => {
  mocks.calls = [];
  vi.unstubAllEnvs();
});

describe('GET /api/cron/subscriptions', () => {
  it('sans CRON_SECRET : 503, rien n’est exécuté', async () => {
    vi.stubEnv('CRON_SECRET', '');
    expect((await call('x')).status).toBe(503);
    expect(mocks.calls).toEqual([]);
  });

  it('secret absent ou faux : 401', async () => {
    vi.stubEnv('CRON_SECRET', 'secret-cron');
    expect((await call()).status).toBe(401);
    expect((await call('autre')).status).toBe(401);
    expect(mocks.calls).toEqual([]);
  });

  it('par défaut : simulation seulement (SUBSCRIPTION_LIFECYCLE_ENABLED absent)', async () => {
    vi.stubEnv('CRON_SECRET', 'secret-cron');
    vi.stubEnv('SUBSCRIPTION_LIFECYCLE_ENABLED', '');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    const response = await call('secret-cron');
    expect(response.status).toBe(200);
    expect(mocks.calls).toEqual([{ enabled: false, appUrl: 'http://localhost' }]);
  });

  it('activé explicitement : applique les échéances', async () => {
    vi.stubEnv('CRON_SECRET', 'secret-cron');
    vi.stubEnv('SUBSCRIPTION_LIFECYCLE_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://clickdrive.ma/');
    await call('secret-cron');
    expect(mocks.calls).toEqual([{ enabled: true, appUrl: 'https://clickdrive.ma' }]);
  });
});
