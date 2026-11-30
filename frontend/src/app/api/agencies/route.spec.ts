import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getPublicCatalog: vi.fn(),
  getAgencies: vi.fn(),
  getVehicles: vi.fn(),
  requirePlatformAdminApi: vi.fn(),
}));

vi.mock('@/lib/services/public-catalog.service', () => ({ getPublicCatalog: mocks.getPublicCatalog }));
vi.mock('@/lib/services/agencies.service', () => ({ agenciesService: { getAgencies: mocks.getAgencies } }));
vi.mock('@/lib/services/vehicles.service', () => ({ vehiclesService: { getVehicles: mocks.getVehicles } }));
vi.mock('@/lib/auth/admin-api', () => ({ requirePlatformAdminApi: mocks.requirePlatformAdminApi }));

import { GET } from './route';

const agency = { id: 'a1', name: 'Agence', slug: 'agence', status: 'ACTIVE', email: '', vehicle_count: 3 };
const call = (query = '') => GET(new NextRequest(`http://localhost/api/agencies${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPublicCatalog.mockResolvedValue({ vehicles: [], agencies: [agency] });
  mocks.requirePlatformAdminApi.mockResolvedValue(null);
  mocks.getAgencies.mockResolvedValue([{ ...agency, email: 'prive@agence.test' }]);
  mocks.getVehicles.mockResolvedValue([]);
});

describe('GET /api/agencies', () => {
  it('liste publique : servie depuis le catalogue en cache, partagée 15 s par le réseau', async () => {
    const response = await call();
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=15');
    expect(await response.json()).toEqual({ success: true, data: [agency], meta: { total: 1 } });
    expect(mocks.getAgencies).not.toHaveBeenCalled();
    expect(mocks.getVehicles).not.toHaveBeenCalled();
    expect(mocks.requirePlatformAdminApi).not.toHaveBeenCalled();
  });

  it('catalogue illisible : lecture directe, sans e-mail, non mise en cache', async () => {
    mocks.getPublicCatalog.mockResolvedValue(null);
    const response = await call();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body.data[0].email).toBe('');
    expect(mocks.getAgencies).toHaveBeenCalledWith(true);
  });

  it('?onlyActive=false : réservé à l’administrateur, lecture directe, jamais mise en cache', async () => {
    const response = await call('?onlyActive=false');
    expect(mocks.requirePlatformAdminApi).toHaveBeenCalledTimes(1);
    expect(mocks.getPublicCatalog).not.toHaveBeenCalled();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.getAgencies).toHaveBeenCalledWith(false);
  });

  it('?onlyActive=false refusé : réponse de refus renvoyée telle quelle', async () => {
    const denied = new Response('{}', { status: 403 });
    mocks.requirePlatformAdminApi.mockResolvedValue(denied);
    expect(await call('?onlyActive=false')).toBe(denied);
    expect(mocks.getAgencies).not.toHaveBeenCalled();
  });
});
