import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAdminBookings } from './admin-dashboard.api';

const page = (rows: unknown[], hasMore: boolean, status = 200) =>
  new Response(JSON.stringify(status === 200 ? { success: true, bookings: rows, pagination: { hasMore } } : { success: false, error: 'Accès refusé' }), { status });

afterEach(() => vi.unstubAllGlobals());

describe('fetchAdminBookings — lecture par pages de 500', () => {
  it('enchaîne les pages tant que le serveur indique qu’il en reste', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(page([{ id: 1 }, { id: 2 }], true))
      .mockResolvedValueOnce(page([{ id: 3 }], false));
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAdminBookings()).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(['/api/bookings?page=1&pageSize=500', '/api/bookings?page=2&pageSize=500']);
  });

  it('une seule requête quand tout tient dans la première page', async () => {
    const fetchMock = vi.fn().mockResolvedValue(page([{ id: 1 }], false));
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAdminBookings()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('s’arrête sur une erreur au lieu de renvoyer une liste partielle', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([{ id: 1 }], true)).mockResolvedValueOnce(page([], false, 403)));
    await expect(fetchAdminBookings()).rejects.toThrow('Accès refusé');
  });

  it('ne boucle pas indéfiniment si le serveur annonce toujours une suite', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => page([{ id: 1 }], true));
    vi.stubGlobal('fetch', fetchMock);
    await fetchAdminBookings();
    expect(fetchMock).toHaveBeenCalledTimes(40);
  });
});
