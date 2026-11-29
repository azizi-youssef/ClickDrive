import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ getAvailabilityForVehicles: vi.fn() }));
vi.mock('@/lib/services/vehicles.service', () => ({ vehiclesService: service }));

import { GET } from './route';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const call = (query: string) => GET(new NextRequest(`http://localhost/api/vehicles/availability${query}`));

describe('GET /api/vehicles/availability', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renvoie un booléen par véhicule, partagé 30 s par le réseau', async () => {
    service.getAvailabilityForVehicles.mockResolvedValue({ [ID_A]: true, [ID_B]: false });
    const response = await call(`?startDate=2030-06-10&endDate=2030-06-14&ids=${ID_A},${ID_B}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=30, stale-while-revalidate=60');
    expect(await response.json()).toEqual({ success: true, data: { available: { [ID_A]: true, [ID_B]: false } } });
    expect(service.getAvailabilityForVehicles).toHaveBeenCalledWith([ID_A, ID_B], '2030-06-10', '2030-06-14');
  });

  it('ignore les identifiants en double', async () => {
    service.getAvailabilityForVehicles.mockResolvedValue({ [ID_A]: true });
    await call(`?startDate=2030-06-10&endDate=2030-06-14&ids=${ID_A},${ID_A}`);
    expect(service.getAvailabilityForVehicles).toHaveBeenCalledWith([ID_A], '2030-06-10', '2030-06-14');
  });

  it('refuse (400) des dates ou des identifiants invalides, trop nombreux ou absents', async () => {
    const many = Array.from({ length: 61 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',');
    for (const query of [
      `?startDate=nope&endDate=2030-06-14&ids=${ID_A}`,
      `?startDate=2030-06-14&endDate=2030-06-10&ids=${ID_A}`,
      `?startDate=2030-06-10&endDate=2030-06-14`,
      `?startDate=2030-06-10&endDate=2030-06-14&ids=pas-un-uuid`,
      `?startDate=2030-06-10&endDate=2030-06-14&ids=${many}`,
      '',
    ]) {
      expect((await call(query)).status).toBe(400);
    }
    expect(service.getAvailabilityForVehicles).not.toHaveBeenCalled();
  });

  it('lecture impossible : 503, jamais « disponible » par défaut', async () => {
    service.getAvailabilityForVehicles.mockResolvedValue(null);
    const response = await call(`?startDate=2030-06-10&endDate=2030-06-14&ids=${ID_A}`);
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('30');
    // Un échec n'est jamais mis en cache
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect((await response.json()).success).toBe(false);
  });

  it('erreur inattendue du service : 503', async () => {
    service.getAvailabilityForVehicles.mockRejectedValue(new Error('boom'));
    expect((await call(`?startDate=2030-06-10&endDate=2030-06-14&ids=${ID_A}`)).status).toBe(503);
  });
});
