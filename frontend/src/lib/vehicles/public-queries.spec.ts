import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testVehicle } from '@/tests/fixtures/vehicle';
import type { Agency } from '@/types';

const mocks = vi.hoisted(() => ({
  findPublicVehicle: vi.fn(),
  getPublicCatalog: vi.fn(),
  getVehicleBySlug: vi.fn(),
  getVehicles: vi.fn(),
}));

vi.mock('@/lib/services/public-catalog.service', () => ({
  findPublicVehicle: mocks.findPublicVehicle,
  getPublicCatalog: mocks.getPublicCatalog,
}));
vi.mock('@/lib/services/vehicles.service', () => ({
  vehiclesService: { getVehicleBySlug: mocks.getVehicleBySlug, getVehicles: mocks.getVehicles },
}));

import { getPublicAlternatives, getPublicVehicleBySlug } from './public-queries';

const activeAgency = { id: 'a1', status: 'ACTIVE', archived_at: null } as unknown as Agency;
const CLIO = testVehicle({ id: 'v1', slug: 'clio', brand: 'Renault', model: 'Clio', agency: activeAgency });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findPublicVehicle.mockResolvedValue(null);
  mocks.getVehicleBySlug.mockResolvedValue(null);
});

describe('getPublicVehicleBySlug', () => {
  it('véhicule du catalogue en cache : aucune lecture en base', async () => {
    mocks.findPublicVehicle.mockResolvedValue(CLIO);
    expect((await getPublicVehicleBySlug('clio'))?.id).toBe('v1');
    expect(mocks.findPublicVehicle).toHaveBeenCalledWith('clio', 'slug');
    expect(mocks.getVehicleBySlug).not.toHaveBeenCalled();
  });

  it('absent du cache (nouveau véhicule) : lu en base, projection publique', async () => {
    mocks.getVehicleBySlug.mockResolvedValue({ ...CLIO, license_plate: '12345-A-6' });
    const vehicle = await getPublicVehicleBySlug('nouveau');
    expect(vehicle?.license_plate).toBe('');
    expect(mocks.getVehicleBySlug).toHaveBeenCalledWith('nouveau');
  });

  it('véhicule non visible (dépublié, agence suspendue) : null, même s’il est encore dans le cache', async () => {
    mocks.findPublicVehicle.mockResolvedValue({ ...CLIO, published: false });
    mocks.getVehicleBySlug.mockResolvedValue({ ...CLIO, agency: { ...activeAgency, status: 'SUSPENDED' } });
    expect(await getPublicVehicleBySlug('clio-depublie')).toBeNull();
  });

  it('erreur d’accès à la base : propagée', async () => {
    mocks.getVehicleBySlug.mockRejectedValue(new Error('panne'));
    await expect(getPublicVehicleBySlug('clio-panne')).rejects.toThrow('panne');
  });
});

describe('getPublicAlternatives', () => {
  const OTHER = testVehicle({ id: 'v2', slug: 'clio-bis', brand: 'Renault', model: 'Clio' });
  const UNRELATED = testVehicle({ id: 'v3', slug: 'x', brand: 'Audi', model: 'A3', category: 'Luxe', transmission: 'AUTOMATIC' });

  it('cherche dans le catalogue en cache, sans relire toute la flotte en base', async () => {
    mocks.getPublicCatalog.mockResolvedValue({ vehicles: [CLIO, OTHER, UNRELATED], agencies: [] });
    const alternatives = await getPublicAlternatives(CLIO);
    expect(alternatives.map((vehicle) => vehicle.id)).toEqual(['v2']);
    expect(mocks.getVehicles).not.toHaveBeenCalled();
  });

  it('catalogue illisible : lecture directe en base', async () => {
    mocks.getPublicCatalog.mockResolvedValue(null);
    mocks.getVehicles.mockResolvedValue([CLIO, OTHER]);
    expect((await getPublicAlternatives(CLIO)).map((vehicle) => vehicle.id)).toEqual(['v2']);
  });

  it('échec complet : aucune alternative, jamais d’erreur', async () => {
    mocks.getPublicCatalog.mockResolvedValue(null);
    mocks.getVehicles.mockRejectedValue(new Error('panne'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await getPublicAlternatives(CLIO)).toEqual([]);
  });
});
