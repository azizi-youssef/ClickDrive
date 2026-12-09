/* eslint-disable @typescript-eslint/no-unused-vars -- le paramètre de requête sert uniquement au typage du gestionnaire */
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withCronMonitoring, withObservability } from './api';
import { currentRequestContext } from './context';

let lines: Record<string, unknown>[] = [];
const capture = (text: string) => lines.push(JSON.parse(text));

beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const req = (headers: Record<string, string> = {}) => new NextRequest('http://localhost/api/x?email=a@b.ma', { headers });

describe('withObservability', () => {
  it('reprend l’identifiant du proxy, le renvoie et journalise la route sans la requête', async (_r: NextRequest) => {
    const handler = withObservability('/api/x', async (_r: NextRequest) => NextResponse.json({ ok: true }));
    const response = await handler(req({ 'x-request-id': 'req-abcdef123' }));
    expect(response.headers.get('x-request-id')).toBe('req-abcdef123');
    expect(lines[0]).toMatchObject({ event: 'api.request', level: 'info', route: '/api/x', requestId: 'req-abcdef123', status: 200 });
    expect(JSON.stringify(lines)).not.toContain('a@b.ma');
  });

  it('crée un identifiant si l’en-tête est absent ou invalide', async (_r: NextRequest) => {
    const handler = withObservability('/api/x', async (_r: NextRequest) => NextResponse.json({}));
    const response = await handler(req({ 'x-request-id': 'avec espace <script>' }));
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rend le contexte disponible dans le gestionnaire', async (_r: NextRequest) => {
    let seen: string | undefined;
    const handler = withObservability('/api/x', async (_r: NextRequest) => {
      seen = currentRequestContext()?.route;
      return NextResponse.json({});
    });
    await handler(req());
    expect(seen).toBe('/api/x');
  });

  it('journalise une réponse 5xx en erreur et une réponse lente en avertissement', async (_r: NextRequest) => {
    await withObservability('/api/x', async (_r: NextRequest) => NextResponse.json({}, { status: 500 }))(req());
    expect(lines[0]).toMatchObject({ level: 'error', status: 500 });
    vi.stubEnv('SLOW_API_MS', '1');
    await withObservability('/api/x', async (_r: NextRequest) => {
      await new Promise((r) => setTimeout(r, 15));
      return NextResponse.json({});
    })(req());
    expect(lines[1]).toMatchObject({ level: 'warn', slow: true });
  });

  it('signale puis relance une exception, sans changer le comportement', async (_r: NextRequest) => {
    const handler = withObservability('/api/x', async (_r: NextRequest) => {
      throw new Error('crash sara@example.com');
    });
    await expect(handler(req())).rejects.toThrow('crash');
    expect(lines.some((l) => l.event === 'api.request' && l.unhandled === true)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain('sara@example.com');
  });

  it('transmet le contexte de route (second argument)', async (_r: NextRequest) => {
    const handler = withObservability('/api/x/[id]', async (_r: NextRequest, ctx: { params: Promise<{ id: string }> }) => NextResponse.json({ id: (await ctx.params).id }));
    const response = await handler(req(), { params: Promise.resolve({ id: '7' }) });
    expect(await response.json()).toEqual({ id: '7' });
  });
});

describe('withCronMonitoring', () => {
  it.each([
    [200, 'ok', 'info'],
    [401, 'denied', 'warn'],
    [500, 'failed', 'error'],
  ])('HTTP %i → %s', async (httpStatus, status, level) => {
    await withCronMonitoring('tracking', async (_r: NextRequest) => NextResponse.json({}, { status: httpStatus }))(req());
    const run = lines.find((l) => l.event === 'cron.run');
    expect(run).toMatchObject({ job: 'tracking', status, level, httpStatus });
    expect(typeof run!.durationMs).toBe('number');
    expect(lines.some((l) => l.event === 'cron.start')).toBe(true);
  });
});
