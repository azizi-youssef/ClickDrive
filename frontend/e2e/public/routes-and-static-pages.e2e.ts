import { expect, test } from '@playwright/test';

/**
 * Routes après la séparation en deux layouts racine (app/(app) dynamique, app/(site)/site-static/[lang] statique).
 * Lecture seule : aucune écriture, aucun compte. Les parcours connectés sont dans e2e/staging (environnement de test).
 */

const LANGS = [
  { code: 'fr', prefix: '', dir: 'ltr' },
  { code: 'nl', prefix: '/nl', dir: 'ltr' },
  { code: 'ar', prefix: '/ar', dir: 'rtl' },
  { code: 'de', prefix: '/de', dir: 'ltr' },
  { code: 'es', prefix: '/es', dir: 'ltr' },
  { code: 'en', prefix: '/en', dir: 'ltr' },
] as const;
const STATIC_PAGES = ['/cgv', '/confidentialite', '/mentions-legales', '/faq', '/about'] as const;

test.describe('Pages statiques par langue', () => {
  for (const path of STATIC_PAGES) {
    for (const lang of LANGS) {
      test(`${lang.prefix || '(fr)'}${path} : 200, langue ${lang.code}, sens ${lang.dir}`, async ({ request }) => {
        const response = await request.get(`${lang.prefix}${path}`, { maxRedirects: 0 });
        expect(response.status()).toBe(200);
        const html = await response.text();
        expect(html).toMatch(new RegExp(`<html[^>]*lang="${lang.code}"[^>]*dir="${lang.dir}"`));
        expect(html).toMatch(/<title>[^<]+<\/title>/);
        expect(html).toMatch(/<h1[^>]*>/);
        // Page mise en cache : jamais de cache privé. Seul le proxy mémorise la langue (cookie clickdrive_locale,
        // sans donnée personnelle) ; le rendu de la page n'en pose aucun autre.
        const cacheControl = response.headers()['cache-control'] ?? '';
        expect(cacheControl).not.toMatch(/private|no-store/);
        const setCookie = response.headers()['set-cookie'] ?? '';
        expect(setCookie === '' || setCookie.startsWith('clickdrive_locale=')).toBe(true);
        expect(setCookie.split(String.fromCharCode(10)).length).toBeLessThanOrEqual(1);
      });
    }
  }

  test('la FAQ contient ses données structurées FAQPage dans chaque langue', async ({ request }) => {
    for (const lang of LANGS) {
      const html = await (await request.get(`${lang.prefix}/faq`)).text();
      expect(html, lang.code).toContain('"@type":"FAQPage"');
    }
  });

  test('textes juridiques : seule la version française est indexable', async ({ request }) => {
    const fr = await (await request.get('/cgv')).text();
    const nl = await (await request.get('/nl/cgv')).text();
    expect(fr).not.toMatch(/<meta name="robots" content="[^"]*noindex/);
    expect(nl).toMatch(/<meta name="robots" content="[^"]*noindex/);
  });
});

test.describe('Redirections et adresses internes', () => {
  test('préfixe du français : /fr/cgv → /cgv (308)', async ({ request }) => {
    const response = await request.get('/fr/cgv', { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(new URL(response.headers().location!, 'http://x').pathname).toBe('/cgv');
  });

  test('zones non traduites : /nl/admin → /admin, /nl/agency → /agency', async ({ request }) => {
    for (const area of ['admin', 'agency']) {
      const response = await request.get(`/nl/${area}`, { maxRedirects: 0 });
      expect(response.status(), area).toBe(308);
      expect(new URL(response.headers().location!, 'http://x').pathname).toBe(`/${area}`);
    }
  });

  test('le dossier interne /site-static n’est jamais une adresse publique', async ({ request }) => {
    for (const path of ['/site-static', '/site-static/fr/cgv', '/site-static/nl/faq']) {
      expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
  });
});

test.describe('Pages 404', () => {
  for (const path of ['/page-inexistante-xyz', '/a/b/c', '/nl/page-inexistante-xyz', '/cars/inexistant-xyz-000']) {
    test(`${path} : vraie 404, non indexable, mise en page du site`, async ({ request }) => {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status()).toBe(404);
      const html = await response.text();
      // Limite connue de Next 16 : un notFound() levé dans une page dynamique sert une coquille HTML sans lang ni
      // contenu (rendu complété côté navigateur). Statut 404, noindex et titre restent garantis côté serveur.
      expect(html).toMatch(/<meta name="robots" content="[^"]*noindex/);
      expect(html).toMatch(/<title>[^<]+<\/title>/);
    });
  }
});

test.describe('Pages dynamiques publiques', () => {
  for (const path of ['/', '/search', '/motos', '/agencies', '/about', '/contact', '/login', '/en', '/ar/search']) {
    test(`${path} : 200 en HTML, en-têtes de sécurité`, async ({ request }) => {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('text/html');
      expect(response.headers()['x-content-type-options']).toBe('nosniff');
      expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
    });
  }
});

test.describe('robots.txt et sitemap.xml', () => {
  test('robots.txt : référence le sitemap et ne publie pas les zones privées', async ({ request }) => {
    const response = await request.get('/robots.txt');
    expect(response.status()).toBe(200);
    const text = await response.text();
    expect(text).toMatch(/^Sitemap: https?:\/\/.+\/sitemap\.xml/m);
    expect(text).not.toMatch(/^Allow: \/(admin|agency|account|api)\b/m);
  });

  test('sitemap.xml : XML valide, alternatives de langue, aucune zone privée ni adresse interne', async ({ request }) => {
    const response = await request.get('/sitemap.xml');
    expect(response.status()).toBe(200);
    const xml = await response.text();
    expect(xml).toContain('<urlset');
    expect(xml).toContain('hreflang="ar"');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname);
    expect(locs.length).toBeGreaterThan(5);
    for (const pathname of locs) {
      expect(pathname, pathname).not.toMatch(/^\/(admin|agency|account|api|site-static|auth|login)(\/|$)/);
    }
  });
});

test.describe('API publiques et API protégées sans session', () => {
  test('/api/health : 200 et base joignable', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);
    expect((await response.json()).success).toBe(true);
  });

  test('/api/vehicles : catalogue public sans plaques ni documents', async ({ request }) => {
    const response = await request.get('/api/vehicles');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    for (const vehicle of body.data as Record<string, unknown>[]) {
      expect(vehicle.license_plate ?? '').toBe('');
      expect(vehicle.unit_number ?? '').toBe('');
      expect(vehicle).not.toHaveProperty('documents');
    }
    expect(response.headers()['cache-control']).toMatch(/s-maxage/);
  });

  const UNKNOWN_AGENCY = '11111111-1111-1111-1111-111111111111';
  const PROTECTED = [
    '/api/bookings',
    '/api/account/profile',
    '/api/agencies/mine',
    '/api/admin/customers',
    '/api/stats/admin',
    `/api/agencies/${UNKNOWN_AGENCY}/vehicles`,
    `/api/agencies/${UNKNOWN_AGENCY}/customers`,
    `/api/agencies/${UNKNOWN_AGENCY}/settings`,
  ];
  for (const path of PROTECTED) {
    test(`${path} : 401 sans session`, async ({ request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(401);
      expect((await response.json()).success).toBe(false);
    });
  }

  test('écritures sans session : refusées (401/403), jamais d’effet', async ({ request }) => {
    for (const [method, path] of [
      ['POST', `/api/agencies/${UNKNOWN_AGENCY}/vehicles`],
      ['PATCH', `/api/agencies/${UNKNOWN_AGENCY}/vehicles/${UNKNOWN_AGENCY}`],
      ['DELETE', `/api/agencies/${UNKNOWN_AGENCY}/vehicles/${UNKNOWN_AGENCY}`],
      ['POST', `/api/agencies/${UNKNOWN_AGENCY}/vehicles/upload`],
    ] as const) {
      const response = await request.fetch(path, { method, data: {} });
      expect([401, 403], `${method} ${path}`).toContain(response.status());
    }
  });

  test('tâches planifiées : jamais accessibles sans le secret', async ({ request }) => {
    for (const path of ['booking-follow-up', 'contracts-worker', 'contracts-metrics', 'contracts-reconcile', 'subscriptions', 'tracking']) {
      for (const method of ['GET', 'POST'] as const) {
        const response = await request.fetch(`/api/cron/${path}`, { method });
        expect([401, 403, 405, 503], `${method} ${path}`).toContain(response.status());
        const bad = await request.fetch(`/api/cron/${path}`, { method, headers: { Authorization: 'Bearer mauvais-secret' } });
        expect([401, 403, 405, 503], `${method} ${path} (mauvais secret)`).toContain(bad.status());
      }
    }
  });

  test('webhooks : refusent une requête non signée', async ({ request }) => {
    const whatsapp = await request.post('/api/webhooks/whatsapp', { data: { entry: [] } });
    expect([401, 403, 503]).toContain(whatsapp.status());
    const tracking = await request.post('/api/webhooks/tracking/traccar', { data: {} });
    expect([401, 403, 404, 503]).toContain(tracking.status());
  });
});
