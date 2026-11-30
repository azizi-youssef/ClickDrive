import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testVehicle } from '@/tests/fixtures/vehicle';

const mocks = vi.hoisted(() => ({
  getPublicVehicles: vi.fn(),
  getVehicles: vi.fn(),
  getServerAuth: vi.fn(),
}));

vi.mock('@/lib/services/public-catalog.service', () => ({ getPublicVehicles: mocks.getPublicVehicles }));
vi.mock('@/lib/services/vehicles.service', () => ({ vehiclesService: { getVehicles: mocks.getVehicles } }));
vi.mock('@/lib/auth/server', () => ({ getServerAuth: mocks.getServerAuth }));
// La création passe par la route agence : hors sujet ici
vi.mock('@/app/api/agencies/[id]/vehicles/route', () => ({ POST: vi.fn() }));

import { GET } from './route';

const PUBLIC_VEHICLE = testVehicle({ id: '11111111-1111-4111-8111-111111111111', slug: 'clio', license_plate: '' });
const FULL_VEHICLE = testVehicle({ id: '11111111-1111-4111-8111-111111111111', slug: 'clio', license_plate: '12345-A-6' });
const call = (query = '') => GET(new NextRequest(`http://localhost/api/vehicles${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPublicVehicles.mockResolvedValue([PUBLIC_VEHICLE]);
  mocks.getVehicles.mockResolvedValue([FULL_VEHICLE]);
  mocks.getServerAuth.mockResolvedValue(null);
});

describe('GET /api/vehicles — liste publique', () => {
  it('servie depuis le catalogue en cache, sans lecture de la liste en base, partagée 15 s par le réseau', async () => {
    const response = await call('?agencyId=a1&category=SUV&sortBy=price_asc');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=15');
    expect(mocks.getVehicles).not.toHaveBeenCalled();
    // Pas de lecture de session : la réponse ne dépend pas de l'appelant, un CDN peut donc la partager
    expect(mocks.getServerAuth).not.toHaveBeenCalled();
    expect(mocks.getPublicVehicles).toHaveBeenCalledWith(
      expect.objectContaining({ agencyId: 'a1', category: 'SUV', sortBy: 'price_asc' })
    );
    const body = await response.json();
    expect(body).toMatchObject({ success: true, meta: { total: 1, limit: 500, offset: 0 } });
    expect(body.data[0].license_plate).toBe('');
  });

  it('transmet les dates au catalogue (une seule lecture de disponibilité)', async () => {
    await call('?startDate=2030-06-10&endDate=2030-06-14');
    expect(mocks.getPublicVehicles).toHaveBeenCalledWith(
      expect.objectContaining({ startDate: '2030-06-10', endDate: '2030-06-14' })
    );
  });

  it('même un SUPER_ADMIN reçoit la projection publique sur l’adresse publique (jamais de plaque dans un cache partagé)', async () => {
    mocks.getServerAuth.mockResolvedValue({ role: 'SUPER_ADMIN' });
    const body = await (await call()).json();
    expect(body.data[0].license_plate).toBe('');
    expect(mocks.getVehicles).not.toHaveBeenCalled();
  });

  it('catalogue illisible : lecture directe en base, projection publique', async () => {
    mocks.getPublicVehicles.mockResolvedValue(null);
    const body = await (await call()).json();
    expect(mocks.getVehicles).toHaveBeenCalledTimes(1);
    expect(body.data[0].license_plate).toBe('');
  });

  it('pagination bornée', async () => {
    mocks.getPublicVehicles.mockResolvedValue([PUBLIC_VEHICLE, { ...PUBLIC_VEHICLE, id: 'b' }, { ...PUBLIC_VEHICLE, id: 'c' }]);
    const body = await (await call('?limit=1&offset=1')).json();
    expect(body.data.map((vehicle: { id: string }) => vehicle.id)).toEqual(['b']);
    expect(body.meta).toEqual({ total: 3, limit: 1, offset: 1 });
  });

  it('période invalide : 400', async () => {
    expect((await call('?startDate=2030-06-14&endDate=2030-06-10')).status).toBe(400);
    expect((await call('?startDate=2030-06-14')).status).toBe(400);
    expect(mocks.getPublicVehicles).not.toHaveBeenCalled();
  });
});

describe('GET /api/vehicles?scope=admin — vue d’administration', () => {
  it('SUPER_ADMIN : liste complète lue en base, jamais mise en cache', async () => {
    mocks.getServerAuth.mockResolvedValue({ role: 'SUPER_ADMIN' });
    const response = await call('?scope=admin&limit=500');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.getPublicVehicles).not.toHaveBeenCalled();
    expect((await response.json()).data[0].license_plate).toBe('12345-A-6');
  });

  it('autre appelant : projection publique, jamais mise en cache', async () => {
    const response = await call('?scope=admin');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect((await response.json()).data[0].license_plate).toBe('');
  });
});
