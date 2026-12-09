import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testVehicle } from '@/tests/fixtures/vehicle';

const mocks = vi.hoisted(() => ({
  getActiveAgencyBySlugWithoutSession: vi.fn(),
  getPublicVehicles: vi.fn(),
  getVehicles: vi.fn(),
}));

// unstable_cache exécute la fonction telle quelle
vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn }));
vi.mock('@/lib/services/agencies.service', () => ({
  agenciesService: { getActiveAgencyBySlugWithoutSession: mocks.getActiveAgencyBySlugWithoutSession },
}));
vi.mock('@/lib/services/vehicles.service', () => ({ vehiclesService: { getVehicles: mocks.getVehicles } }));
vi.mock('@/lib/services/public-catalog.service', () => ({ getPublicVehicles: mocks.getPublicVehicles }));

import { loadAgencyVehicles, loadPublicAgency } from './data';

const AGENCY = { id: 'a1', slug: 'agence-test', name: 'Agence Test', status: 'ACTIVE', archived_at: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getActiveAgencyBySlugWithoutSession.mockResolvedValue(AGENCY);
  mocks.getPublicVehicles.mockResolvedValue([testVehicle({ id: 'v1', agency_id: 'a1' })]);
  mocks.getVehicles.mockResolvedValue([]);
});

describe('loadPublicAgency', () => {
  it('agence active : lue sans cookies (cache partagé), adresse décodée', async () => {
    expect(await loadPublicAgency('agence%2Dtest')).toMatchObject({ id: 'a1', slug: 'agence-test' });
    expect(mocks.getActiveAgencyBySlugWithoutSession).toHaveBeenCalledWith('agence-test');
  });

  it('agence absente : null (404), sans erreur', async () => {
    mocks.getActiveAgencyBySlugWithoutSession.mockResolvedValue(null);
    expect(await loadPublicAgency('inconnue')).toBeNull();
  });

  it('agence suspendue ou archivée : null', async () => {
    mocks.getActiveAgencyBySlugWithoutSession.mockResolvedValue({ ...AGENCY, status: 'SUSPENDED' });
    expect(await loadPublicAgency('suspendue')).toBeNull();
    mocks.getActiveAgencyBySlugWithoutSession.mockResolvedValue({ ...AGENCY, archived_at: '2026-01-01T00:00:00Z' });
    expect(await loadPublicAgency('archivee')).toBeNull();
  });

  it('erreur d’accès à la base : propagée, jamais présentée comme « introuvable »', async () => {
    mocks.getActiveAgencyBySlugWithoutSession.mockRejectedValue(new Error('panne'));
    await expect(loadPublicAgency('en-panne')).rejects.toThrow('panne');
  });
});

describe('loadAgencyVehicles', () => {
  it('flotte lue dans le catalogue en cache, sans lecture de la liste en base', async () => {
    const fleet = await loadAgencyVehicles('a1');
    expect(fleet?.map((vehicle) => vehicle.id)).toEqual(['v1']);
    expect(mocks.getPublicVehicles).toHaveBeenCalledWith({ agencyId: 'a1' });
    expect(mocks.getVehicles).not.toHaveBeenCalled();
  });

  it('catalogue illisible : lecture directe en base', async () => {
    mocks.getPublicVehicles.mockResolvedValue(null);
    mocks.getVehicles.mockResolvedValue([testVehicle({ id: 'v2', agency_id: 'a1' })]);
    expect((await loadAgencyVehicles('a1'))?.map((vehicle) => vehicle.id)).toEqual(['v2']);
    expect(mocks.getVehicles).toHaveBeenCalledWith({ agencyId: 'a1' });
  });

  it('échec complet : null (la page charge côté navigateur)', async () => {
    mocks.getPublicVehicles.mockResolvedValue(null);
    mocks.getVehicles.mockRejectedValue(new Error('panne'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await loadAgencyVehicles('a1')).toBeNull();
  });
});
