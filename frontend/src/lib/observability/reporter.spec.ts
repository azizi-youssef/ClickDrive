import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSentryEvent, parseSentryDsn, reportError, resetReporterRateLimit } from './reporter';

const DSN = 'https://abc123publickey@o1.ingest.sentry.io/4507';

beforeEach(() => {
  resetReporterRateLimit();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('parseSentryDsn', () => {
  it('construit l’adresse d’ingestion', () => {
    expect(parseSentryDsn(DSN)).toEqual({ endpoint: 'https://o1.ingest.sentry.io/api/4507/envelope/', publicKey: 'abc123publickey', dsn: DSN });
  });
  it.each([undefined, '', 'pas une url', 'http://k@host/1', 'https://host/1', 'https://k@host/abc'])('refuse « %s »', (value) => {
    expect(parseSentryDsn(value)).toBeNull();
  });
});

describe('reportError', () => {
  it('n’envoie rien sans SENTRY_DSN, mais journalise', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    reportError(new Error('boom'), { route: '/api/x' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it('envoie à Sentry sans aucune donnée personnelle', async () => {
    vi.stubEnv('SENTRY_DSN', DSN);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    reportError(new Error('Échec pour sara@example.com Bearer abc.def.ghi'), { route: '/api/bookings', method: 'POST', requestId: 'req-12345678' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://o1.ingest.sentry.io/api/4507/envelope/');
    expect(String(init.body)).not.toMatch(/sara@example\.com|abc\.def\.ghi/);
    expect(String(init.body)).toContain('req-12345678');
    expect(init.headers['X-Sentry-Auth']).toContain('sentry_key=abc123publickey');
  });

  it('ne lève jamais si Sentry est injoignable', async () => {
    vi.stubEnv('SENTRY_DSN', DSN);
    const fetchMock = vi.fn().mockRejectedValue(new Error('réseau'));
    vi.stubGlobal('fetch', fetchMock);
    expect(() => reportError(new Error('x'))).not.toThrow();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });

  it('plafonne le débit d’envoi', async () => {
    vi.stubEnv('SENTRY_DSN', DSN);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    for (let i = 0; i < 50; i += 1) reportError(new Error(`e${i}`));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.length).toBe(20);
  });
});

describe('buildSentryEvent', () => {
  it('ne contient ni utilisateur, ni en-têtes, ni cookies', () => {
    const event = buildSentryEvent(new Error('x'), { route: '/api/a' }, 'id');
    expect(Object.keys(event)).not.toEqual(expect.arrayContaining(['user', 'request']));
  });
});
