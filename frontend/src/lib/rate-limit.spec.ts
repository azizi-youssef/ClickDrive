import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUpstashRateLimit, resetUpstashCircuit } from './rate-limit';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://exemple.upstash.io/');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'jeton-de-test');
  vi.stubEnv('KV_REST_API_URL', '');
  vi.stubEnv('KV_REST_API_TOKEN', '');
  fetchMock.mockReset();
  resetUpstashCircuit();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reply = (result: unknown, status = 200) => new Response(JSON.stringify({ result }), { status });

describe('checkUpstashRateLimit', () => {
  it('sans configuration : null (le limiteur SQL prend le relais)', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse une URL qui n’est pas en https', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'http://exemple.upstash.io');
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
  });

  it('autorise jusqu’à la limite puis refuse avec le délai restant', async () => {
    fetchMock.mockResolvedValueOnce(reply([5, 42_000]));
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(reply([6, 41_200]));
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toEqual({ ok: false, retryAfterSec: 42 });
  });

  it('envoie un script atomique, avec une clé hachée (jamais l’identifiant en clair) et le jeton en en-tête', async () => {
    fetchMock.mockResolvedValueOnce(reply([1, 60_000]));
    await checkUpstashRateLimit('contracts-upload:user-123', 20, 600_000);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://exemple.upstash.io');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer jeton-de-test');
    const command = JSON.parse(init.body as string) as string[];
    expect(command[0]).toBe('EVAL');
    expect(command[1]).toContain('PEXPIRE');
    expect(command[3]).toMatch(/^rl:[0-9a-f]{64}$/);
    expect(command[3]).not.toContain('user-123');
    expect(command[4]).toBe('600000');
  });

  it('panne ou réponse invalide : null, jamais une erreur ni un blocage', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
    fetchMock.mockResolvedValueOnce(reply('nope', 500));
    expect(await checkUpstashRateLimit('k', 5, 60_000)).toBeNull();
  });
});
