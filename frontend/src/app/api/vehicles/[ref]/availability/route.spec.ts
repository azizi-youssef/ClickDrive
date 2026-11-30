import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testVehicle } from '@/tests/fixtures/vehicle';

const mocks = vi.hoisted(() => ({
  findPublicVehicle: vi.fn(),
  getVehicleBySlug: vi.fn(),
  getVehicleById: vi.fn(),
  getAvailabilityStatus: vi.fn(),
}));

vi.mock('@/lib/services/public-catalog.service', () => ({ findPublicVehicle: mocks.findPublicVehicle }));
vi.mock('@/lib/services/vehicles.service', () => ({
  vehiclesService: {
    getVehicleBySlug: mocks.getVehicleBySlug,
    getVehicleById: mocks.getVehicleById,
    getAvailabilityStatus: mocks.getAvailabilityStatus,
  },
}));

import { GET } from './route';

const ID = '11111111-1111-4111-8111-111111111111';
const VEHICLE = testVehicle({ id: ID, slug: 'clio' });
const QUERY = '?startDate=2030-06-10&endDate=2030-06-14';
const call = (ref: string, query = QUERY) =>
  GET(new NextRequest(`http://localhost/api/vehicles/${ref}/availability${query}`), { params: Promise.resolve({ ref }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findPublicVehicle.mockResolvedValue(null);
  mocks.getVehicleBySlug.mockResolvedValue(null);
  mocks.getVehicleById.mockResolvedValue(null);
  mocks.getAvailabilityStatus.mockResolvedValue('AVAILABLE');
});

describe('GET /api/vehicles/[ref]/availability', () => {
  it('véhicule du catalogue en cache : aucune lecture d’existence, une seule vérification de disponibilité', async () => {
    mocks.findPublicVehicle.mockResolvedValue(VEHICLE);
    const response = await call(ID);
    expect(await response.json()).toEqual({ success: true, data: { status: 'AVAILABLE', available: true } });
    expect(mocks.getVehicleBySlug).not.toHaveBeenCalled();
    expect(mocks.getVehicleById).not.toHaveBeenCalled();
    expect(mocks.getAvailabilityStatus).toHaveBeenCalledWith(ID, '2030-06-10', '2030-06-14');
  });

  it('identifiant absent du cache : une seule recherche en base, par identifiant (jamais comme adresse)', async () => {
    mocks.getVehicleById.mockResolvedValue(VEHICLE);
    expect((await call(ID)).status).toBe(200);
    expect(mocks.getVehicleBySlug).not.toHaveBeenCalled();
    expect(mocks.getVehicleById).toHaveBeenCalledTimes(1);
  });

  it('adresse absente du cache : recherche par adresse, puis par identifiant', async () => {
    mocks.getVehicleBySlug.mockResolvedValue(VEHICLE);
    expect((await call('clio')).status).toBe(200);
    expect(mocks.getVehicleBySlug).toHaveBeenCalledWith('clio');
    expect(mocks.getVehicleById).not.toHaveBeenCalled();
  });

  it('véhicule inconnu : 404, sans vérification de disponibilité', async () => {
    const response = await call(ID);
    expect(response.status).toBe(404);
    expect(mocks.getAvailabilityStatus).not.toHaveBeenCalled();
  });

  it('vérification impossible : 503, jamais « disponible »', async () => {
    mocks.findPublicVehicle.mockResolvedValue(VEHICLE);
    mocks.getAvailabilityStatus.mockResolvedValue('UNKNOWN');
    const response = await call(ID);
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('période invalide : 400 avant toute lecture', async () => {
    expect((await call(ID, '?startDate=2030-06-14&endDate=2030-06-10')).status).toBe(400);
    expect(mocks.findPublicVehicle).not.toHaveBeenCalled();
  });
});
