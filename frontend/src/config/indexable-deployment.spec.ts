import { describe, expect, it, vi } from 'vitest';
import { isIndexableDeployment } from './site';

describe('isIndexableDeployment', () => {
  it.each([
    [{}, true],
    [{ VERCEL_ENV: '' }, true],
    [{ VERCEL_ENV: 'production' }, true],
    [{ VERCEL_ENV: 'preview' }, false],
    [{ VERCEL_ENV: 'development' }, false],
    [{ VERCEL_ENV: ' preview ' }, false],
  ])('%j → %s', (env, expected) => {
    expect(isIndexableDeployment(env)).toBe(expected);
  });
});

describe('robots.txt', () => {
  it('production : règles habituelles ; aperçu : tout interdit, sans plan de site', async () => {
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'production');
    const production = (await import('@/app/robots')).default();
    expect(JSON.stringify(production.rules)).toContain('/search');
    expect(production.sitemap).toBeTruthy();

    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    const preview = (await import('@/app/robots')).default();
    expect(preview.rules).toEqual([{ userAgent: '*', disallow: ['/'] }]);
    expect(preview.sitemap).toBeUndefined();
    vi.unstubAllEnvs();
  });
});
