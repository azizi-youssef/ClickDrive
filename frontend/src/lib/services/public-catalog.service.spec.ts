import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testVehicle } from '@/tests/fixtures/vehicle';

const mocks = vi.hoisted(() => ({
  getAgencies: vi.fn(),
  getActiveAgenciesWithoutSession: vi.fn(),
  getVehicles: vi.fn(),
  getAvailabilityForVehicles: vi.fn(),
  cacheCalls: 0,
}));

// unstable_cache exécute la fonction telle quelle : on vérifie ce qu'elle appelle
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>) => () => {
    mocks.cacheCalls += 1;
    return fn();
  },
}));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => undefined }));
vi.mock('@/lib/services/agencies.service', () => ({
  agenciesService: {
    getAgencies: mocks.getAgencies,
    getActiveAgenciesWithoutSession: mocks.getActiveAgenciesWithoutSession,
  },
}));
vi.mock('@/lib/services/vehicles.service', () => ({
  vehiclesService: { getVehicles: mocks.getVehicles, getAvailabilityForVehicles: mocks.getAvailabilityForVehicles },
}));

import { findPublicVehicle, getPublicCatalog, getPublicVehicles, PUBLIC_CATALOG_REVALIDATE_SECONDS } from './public-catalog.service';

const agency = { id: 'a1', name: 'Agence Test', slug: 'agence-test', status: 'ACTIVE' };

describe('getPublicCatalog', () => {
  const previousKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheCalls = 0;
    mocks.getAgencies.mockResolvedValue([agency]);
    mocks.getActiveAgenciesWithoutSession.mockResolvedValue([agency]);
    mocks.getVehicles.mockResolvedValue([]);
  });

  afterEach(() => {
    if (previousKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousKey;
  });

  it('en cache, ne lit jamais les cookies (lecture des agences sans session)', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-de-test';
    const catalog = await getPublicCatalog();
    expect(mocks.cacheCalls).toBe(1);
    expect(mocks.getActiveAgenciesWithoutSession).toHaveBeenCalledTimes(1);
    expect(mocks.getAgencies).not.toHaveBeenCalled();
    expect(catalog?.agencies.map((a) => a.id)).toEqual(['a1']);
  });

  it('sans clé serveur, lecture directe hors cache', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    await getPublicCatalog();
    expect(mocks.cacheCalls).toBe(0);
    expect(mocks.getAgencies).toHaveBeenCalledWith(true);
    expect(mocks.getActiveAgenciesWithoutSession).not.toHaveBeenCalled();
  });

  it('renvoie null quand la lecture échoue (repli côté navigateur)', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-de-test';
    mocks.getVehicles.mockRejectedValue(new Error('panne'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await getPublicCatalog()).toBeNull();
  });

  it('cache court : un changement de prix ou de statut apparaît en moins d’une minute', () => {
    expect(PUBLIC_CATALOG_REVALIDATE_SECONDS).toBeLessThanOrEqual(30);
  });
});

describe('catalogue en cache : véhicules filtrés et recherche par adresse', () => {
  const previousKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const A = testVehicle({ id: '11111111-1111-4111-8111-111111111111', slug: 'clio-a', agency_id: 'a1', daily_price: 350 });
  const B = testVehicle({ id: '22222222-2222-4222-8222-222222222222', slug: 'tucson-b', agency_id: 'a2', daily_price: 700, brand: 'Hyundai' });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-de-test';
    mocks.getActiveAgenciesWithoutSession.mockResolvedValue([agency]);
    mocks.getVehicles.mockResolvedValue([A, B]);
  });

  afterEach(() => {
    if (previousKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousKey;
  });

  it('sans dates : filtre en mémoire, aucune lecture de disponibilité', async () => {
    const result = await getPublicVehicles({ agencyId: 'a2' });
    expect(result?.map((vehicle) => vehicle.slug)).toEqual(['tucson-b']);
    expect(mocks.getAvailabilityForVehicles).not.toHaveBeenCalled();
    // La liste complète est lue une fois, sans filtre : l'API publique ne peut pas multiplier les entrées de cache
    expect(mocks.getVehicles).toHaveBeenCalledWith();
  });

  it('avec dates : une seule lecture de disponibilité, sur les véhicules retenus', async () => {
    mocks.getAvailabilityForVehicles.mockResolvedValue({ [A.id]: true, [B.id]: false });
    const result = await getPublicVehicles({ startDate: '2030-06-10', endDate: '2030-06-14' });
    expect(result?.map((vehicle) => vehicle.id)).toEqual([A.id]);
    expect(mocks.getAvailabilityForVehicles).toHaveBeenCalledTimes(1);
    expect(mocks.getAvailabilityForVehicles).toHaveBeenCalledWith([A.id, B.id], '2030-06-10', '2030-06-14');
  });

  it('disponibilité illisible ou catalogue illisible : null, jamais « tout est libre »', async () => {
    mocks.getAvailabilityForVehicles.mockResolvedValue(null);
    expect(await getPublicVehicles({ startDate: '2030-06-10', endDate: '2030-06-14' })).toBeNull();
    mocks.getVehicles.mockRejectedValue(new Error('panne'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await getPublicVehicles()).toBeNull();
  });

  it('aucun véhicule retenu : pas d’appel de disponibilité', async () => {
    expect(await getPublicVehicles({ agencyId: 'inconnue', startDate: '2030-06-10', endDate: '2030-06-14' })).toEqual([]);
    expect(mocks.getAvailabilityForVehicles).not.toHaveBeenCalled();
  });

  it('findPublicVehicle : par adresse, ou par identifiant sur demande ; null si absent', async () => {
    expect((await findPublicVehicle('clio-a'))?.id).toBe(A.id);
    expect((await findPublicVehicle(B.id))?.slug).toBe('tucson-b');
    expect(await findPublicVehicle(B.id, 'slug')).toBeNull();
    expect(await findPublicVehicle('inconnu')).toBeNull();
  });
});
