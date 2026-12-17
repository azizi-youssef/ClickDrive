import { describe, expect, it, vi } from 'vitest';
import { createResilientFetch, SupabaseCircuitOpenError } from './resilient-fetch';

const URL_REST = 'https://x.supabase.co/rest/v1/vehicles?select=id';
const fast = { retryBaseMs: 1, openMs: 50 };
const ok = () => new Response('{}', { status: 200 });

describe('createResilientFetch', () => {
  it('reprend une lecture après une erreur réseau puis réussit', async () => {
    const base = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(ok());
    const f = createResilientFetch(fast, base as unknown as typeof fetch);
    const res = await f(URL_REST);
    expect(res.status).toBe(200);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('reprend sur 503 pour un GET mais jamais pour une écriture', async () => {
    const base = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
    const f = createResilientFetch(fast, base as unknown as typeof fetch);
    await f(URL_REST);
    expect(base).toHaveBeenCalledTimes(3);
    base.mockClear();
    await f('https://x.supabase.co/rest/v1/rpc/agency_decide_booking', { method: 'POST', body: '{}' });
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('ne reprend pas sur 4xx/500 applicatif', async () => {
    const base = vi.fn().mockResolvedValue(new Response('', { status: 500 }));
    const f = createResilientFetch(fast, base as unknown as typeof fetch);
    await f(URL_REST);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it("ouvre le disjoncteur après 5 échecs, échoue vite, puis se referme après une sonde réussie", async () => {
    const base = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const f = createResilientFetch({ ...fast, maxRetries: 0 }, base as unknown as typeof fetch);
    for (let i = 0; i < 5; i += 1) await expect(f(URL_REST)).rejects.toThrow('fetch failed');
    expect(f.circuit().state).toBe('open');
    base.mockClear();
    await expect(f(URL_REST)).rejects.toBeInstanceOf(SupabaseCircuitOpenError);
    expect(base).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 60));
    expect(f.circuit().state).toBe('half-open');
    base.mockResolvedValue(ok());
    await f(URL_REST);
    expect(f.circuit().state).toBe('closed');
  });

  it("n'inflige pas d'échec au disjoncteur quand l'appelant annule", async () => {
    const controller = new AbortController();
    const base = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    const f = createResilientFetch({ ...fast, maxRetries: 0 }, base as unknown as typeof fetch);
    await expect(f(URL_REST, { signal: controller.signal })).rejects.toThrow();
    expect(f.circuit().consecutiveFailures).toBe(0);
  });

  it('applique un délai maximal à la requête', async () => {
    const base = vi.fn().mockImplementation((_u: unknown, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
    );
    const f = createResilientFetch({ ...fast, readTimeoutMs: 20, maxRetries: 0 }, base as unknown as typeof fetch);
    await expect(f(URL_REST)).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
