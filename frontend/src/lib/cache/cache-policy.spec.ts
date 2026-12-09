import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Garde-fous de la politique de cache du catalogue, vérifiés sur le code source :
 *  1. toute route qui écrit une table visible des visiteurs invalide le cache (sinon : données périmées jusqu'à 20 s) ;
 *  2. seules les routes publiques connues peuvent envoyer un cache HTTP partagé (`public, s-maxage`) ;
 *  3. seuls les modules connus utilisent `unstable_cache` (jamais sur des données personnelles).
 */

const SRC = path.resolve(__dirname, '../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.(spec|test)\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const FILES = sourceFiles(SRC).map((file) => ({
  rel: path.relative(SRC, file).split(path.sep).join('/'),
  text: readFileSync(file, 'utf8'),
}));

/** Écritures sur les tables dont le contenu apparaît dans le catalogue public (véhicules, photos, agences, avis → note) */
const PUBLIC_TABLE_WRITE = /from\('(vehicles|agencies|vehicle_images|reviews)'\)\s*\.(insert|update|upsert|delete)\(/;

/** Écritures sans invalidation propre, avec la raison (l'appelant invalide, ou rien de public ne change) */
const WRITES_WITHOUT_INVALIDATION: Record<string, string> = {
  'lib/services/agencies.service.ts': 'updateAgencyStatus : appelé uniquement par app/api/agencies/[id]/status/route.ts, qui invalide',
  'lib/services/reviews.service.ts': 'addReview : appelé uniquement par app/api/reviews/route.ts, qui invalide',
};

describe('Invalidation du cache après une écriture visible des visiteurs', () => {
  const writers = FILES.filter((file) => PUBLIC_TABLE_WRITE.test(file.text));

  it('le détecteur trouve bien les routes d’écriture connues (pas de faux sentiment de sécurité)', () => {
    const names = writers.map((file) => file.rel);
    expect(names).toEqual(
      expect.arrayContaining([
        'app/api/agencies/[id]/vehicles/route.ts',
        'app/api/agencies/[id]/vehicles/[vehicleId]/route.ts',
        'app/api/agencies/[id]/branding/route.ts',
        'app/api/admin/agencies/[id]/route.ts',
        'app/api/reviews/invitation/route.ts',
        'lib/services/reviews.service.ts',
      ])
    );
  });

  it.each(writers.map((file) => [file.rel, file.text] as const))('%s invalide le cache public ou est une exception documentée', (rel, text) => {
    if (rel in WRITES_WITHOUT_INVALIDATION) return;
    expect(text, `${rel} écrit une table publique sans appeler invalidatePublicCatalog()`).toContain('invalidatePublicCatalog');
  });

  it('les appelants des exceptions invalident bien eux-mêmes', () => {
    const byRel = new Map(FILES.map((file) => [file.rel, file.text]));
    expect(byRel.get('app/api/agencies/[id]/status/route.ts')).toContain('invalidatePublicCatalog');
    expect(byRel.get('app/api/reviews/route.ts')).toContain('invalidatePublicCatalog');
  });

  it('la publication d’un avis invalide le cache par les deux chemins (client connecté et lien d’invitation)', () => {
    const byRel = new Map(FILES.map((file) => [file.rel, file.text]));
    expect(byRel.get('app/api/reviews/route.ts')).toContain('invalidatePublicCatalog();');
    expect(byRel.get('app/api/reviews/invitation/route.ts')).toContain('invalidatePublicCatalog();');
  });
});

describe('Cache HTTP partagé (CDN) : uniquement les routes publiques sans donnée personnelle', () => {
  const PUBLIC_CACHE_ROUTES = [
    'app/api/vehicles/route.ts',
    'app/api/vehicles/availability/route.ts',
    'app/api/vehicles/[ref]/route.ts',
    'app/api/agencies/route.ts',
    'app/api/reviews/route.ts',
  ];

  /**
   * Routes publiques en cache qui lisent aussi la session, avec la raison pour laquelle c'est sans risque.
   * Les tests de route correspondants vérifient les en-têtes (route.spec.ts : `no-store` pour la vue admin).
   */
  const SESSION_READERS: Record<string, string> = {
    'app/api/vehicles/route.ts': 'vue ?scope=admin isolée par l’adresse et servie en no-store ; écritures (POST) authentifiées, jamais en cache',
    'app/api/vehicles/[ref]/route.ts': 'la session ne sert qu’aux méthodes d’écriture (PATCH, DELETE) ; la lecture publique ne l’utilise pas',
    'app/api/reviews/route.ts': 'la session ne sert qu’à la publication d’un avis (POST) ; la lecture publique ne l’utilise pas',
  };

  /** Texte du gestionnaire GET d'une route (jusqu'au gestionnaire exporté suivant) */
  const getHandlerOf = (text: string): string => {
    const start = text.indexOf('export async function GET');
    const next = text.indexOf('export async function', start + 10);
    return text.slice(start, next === -1 ? undefined : next);
  };

  it('seules les routes publiques connues envoient « public, s-maxage »', () => {
    const found = FILES.filter((file) => /public,\s*s-maxage/.test(file.text) && !file.rel.endsWith('.tsx')).map((file) => file.rel);
    expect(found.sort()).toEqual([...PUBLIC_CACHE_ROUTES].sort());
  });

  it('aucune route de compte, de réservation, d’agence privée ou d’administration n’est mise en cache partagé', () => {
    const risky = FILES.filter(
      (file) =>
        /^app\/api\/(account|admin|auth|bookings|agency|tracking|cron)\//.test(file.rel) ||
        /^app\/api\/agencies\/\[id\]\//.test(file.rel)
    ).filter((file) => /s-maxage|stale-while-revalidate/.test(file.text));
    expect(risky.map((file) => file.rel)).toEqual([]);
  });

  it('les réponses publiques en cache ne contiennent jamais de session (pas de lecture de cookies)', () => {
    for (const rel of PUBLIC_CACHE_ROUTES) {
      if (rel in SESSION_READERS) continue;
      const text = FILES.find((file) => file.rel === rel)!.text;
      expect(text, rel).not.toMatch(/getServerAuth|cookies\(\)/);
    }
  });

  it('la vue admin de /api/vehicles est servie en no-store, avant toute réponse en cache public', () => {
    const text = FILES.find((file) => file.rel === 'app/api/vehicles/route.ts')!.text;
    const adminBranch = text.indexOf("searchParams.get('scope') === 'admin'");
    const publicCache = text.indexOf('headers: PUBLIC_LIST_CACHE');
    expect(adminBranch).toBeGreaterThan(-1);
    expect(adminBranch).toBeLessThan(publicCache);
    expect(text.slice(adminBranch, publicCache)).toContain('headers: NO_STORE');
  });

  it.each(['app/api/vehicles/[ref]/route.ts', 'app/api/reviews/route.ts'])(
    '%s : le gestionnaire GET public ne lit pas la session (seules les écritures le font)',
    (rel) => {
      const text = FILES.find((file) => file.rel === rel)!.text;
      expect(getHandlerOf(text)).not.toContain('getServerAuth');
    }
  );

});

describe('unstable_cache : uniquement pour des données publiques', () => {
  it('seuls les modules de catalogue, de fiche d’agence et de délai de réponse l’utilisent', () => {
    const users = FILES.filter((file) => /\bunstable_cache\(/.test(file.text)).map((file) => file.rel);
    expect(users.sort()).toEqual(
      [
        'app/(app)/agencies/[slug]/data.ts',
        'lib/bookings/response-time.ts',
        'lib/services/public-catalog.service.ts',
      ].sort()
    );
  });

  it('ces modules ne lisent aucune donnée de session ni de client', () => {
    for (const rel of ['app/(app)/agencies/[slug]/data.ts', 'lib/bookings/response-time.ts', 'lib/services/public-catalog.service.ts']) {
      const text = FILES.find((file) => file.rel === rel)!.text;
      expect(text, rel).not.toMatch(/getServerAuth|cookies\(\)|customer_(email|phone|name)|\bcin\b|license_number/);
    }
  });
});

describe('La disponibilité à la réservation n’est jamais lue dans le cache du catalogue', () => {
  const BOOKING_PATH = [
    'lib/services/bookings.service.ts',
    'app/api/bookings/route.ts',
    'app/api/bookings/[ref]/status/route.ts',
    'app/api/agencies/[id]/bookings/route.ts',
  ];

  it.each(BOOKING_PATH)('%s n’importe ni le catalogue en cache ni unstable_cache', (rel) => {
    const file = FILES.find((candidate) => candidate.rel === rel);
    if (!file) return; // chemin renommé : les autres entrées gardent le contrôle
    expect(file.text).not.toMatch(/public-catalog\.service|getPublicCatalog|getPublicVehicles|unstable_cache/);
  });

  it('la création d’une demande revérifie la disponibilité en base juste avant l’insertion, et refuse si elle est inconnue', () => {
    const text = FILES.find((file) => file.rel === 'lib/services/bookings.service.ts')!.text;
    const create = text.slice(text.indexOf('async createBookingRequest('));
    const check = create.indexOf('this.getAvailabilityStatus(');
    const insert = create.indexOf(".from('bookings')", check);
    expect(check).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(check);
    expect(create.slice(check, insert)).toMatch(/availability === 'UNKNOWN'/);
    expect(create.slice(check, insert)).toMatch(/availability === 'UNAVAILABLE'/);
  });

});
