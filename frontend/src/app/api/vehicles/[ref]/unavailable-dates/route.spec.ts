import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AvailabilityValidationError } from '@/lib/availability/status';

const service = vi.hoisted(() => ({
  getVehicleBySlug: vi.fn(),
  getVehicleById: vi.fn(),
  getUnavailableRanges: vi.fn(),
}));
vi.mock('@/lib/services/vehicles.service', () => ({ vehiclesService: service }));

import { GET } from './route';

const VEHICLE_ID = '11111111-1111-4111-8111-111111111111';
const call = (query = '', ref = 'dacia-duster') =>
  GET(new NextRequest(`http://localhost/api/vehicles/${ref}/unavailable-dates${query}`), { params: Promise.resolve({ ref }) });

describe('GET /api/vehicles/[ref]/unavailable-dates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.getVehicleBySlug.mockResolvedValue({ id: VEHICLE_ID });
    service.getVehicleById.mockResolvedValue(null);
  });

  it('renvoie uniquement des plages de dates, sans mise en cache', async () => {
    service.getUnavailableRanges.mockResolvedValue({
      status: 'OK',
      closed: false,
      ranges: [{ start: '2030-07-10', end: '2030-07-15' }],
    });
    const response = await call('?from=2030-06-10&to=2031-06-10');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body).toEqual({
      success: true,
      data: { from: '2030-06-10', to: '2031-06-10', closed: false, ranges: [{ start: '2030-07-10', end: '2030-07-15' }] },
    });
    expect(service.getUnavailableRanges).toHaveBeenCalledWith(VEHICLE_ID, { from: '2030-06-10', to: '2031-06-10' });
  });

  it('sans paramètre : fenêtre d’un an à partir d’aujourd’hui', async () => {
    service.getUnavailableRanges.mockResolvedValue({ status: 'OK', closed: false, ranges: [] });
    const response = await call();
    expect(response.status).toBe(200);
    const [, window] = service.getUnavailableRanges.mock.calls[0]!;
    expect(window.from <= window.to).toBe(true);
    expect((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000).toBe(365);
  });

  it('refuse une fenêtre invalide ou trop grande (400)', async () => {
    for (const query of ['?from=nope', '?from=2030-06-10&to=2030-06-01', '?from=2030-01-01&to=2035-01-01']) {
      expect((await call(query)).status).toBe(400);
    }
    expect(service.getUnavailableRanges).not.toHaveBeenCalled();
  });

  it('véhicule introuvable : 404', async () => {
    service.getVehicleBySlug.mockResolvedValue(null);
    expect((await call('?from=2030-06-10&to=2030-07-10', 'inconnu')).status).toBe(404);
  });

  it('lecture impossible : 503, jamais une liste vide qui laisserait croire que tout est libre', async () => {
    service.getUnavailableRanges.mockResolvedValue({ status: 'UNKNOWN' });
    const response = await call('?from=2030-06-10&to=2030-07-10');
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('30');
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.data).toEqual({ status: 'UNKNOWN' });
  });

  it('identifiant invalide : 400', async () => {
    service.getUnavailableRanges.mockRejectedValue(new AvailabilityValidationError());
    expect((await call('?from=2030-06-10&to=2030-07-10')).status).toBe(400);
  });
});
