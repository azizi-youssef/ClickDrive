import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUpstashRateLimit, resetUpstashCircuit } from './rate-limit';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://exemple.upstash.io');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'jeton-de-test');
  fetchMock.mockReset();
  resetUpstashCircuit();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('disjoncteur Upstash', () => {
  it('après un échec, ignore Upstash 30 s sans appel réseau, puis réessaie', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(30_001);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ result: [1, 60_000] })));
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
