import { describe, expect, it } from 'vitest';
import { pathOnly, redact, REDACTED, scrubString } from './redact';

describe('redact — champs sensibles par nom', () => {
  it.each([
    'password', 'newPassword', 'token', 'access_token', 'refreshToken', 'authorization', 'cookie', 'set-cookie',
    'apiKey', 'api_key', 'SUPABASE_SERVICE_ROLE_KEY', 'secret', 'CRON_SECRET', 'sentry_dsn',
    'email', 'customer_email', 'customerEmail', 'phone', 'customer_phone', 'whatsapp', 'cin', 'customer_cin',
    'license_number', 'driving_licence', 'passport', 'birth_date', 'dob', 'iban', 'rib', 'cvv', 'card_number',
    'full_name', 'first_name', 'lastName', 'customer_name', 'customer_notes', 'address', 'national_id',
  ])('masque « %s »', (key) => {
    expect((redact({ [key]: 'valeur-privée' }) as Record<string, unknown>)[key]).toBe(REDACTED);
  });

  it.each(['status', 'durationMs', 'route', 'method', 'requestId', 'job', 'hotel', 'agencyId', 'vehicle_id', 'count', 'booking_status'])(
    'garde « %s » lisible (aucun faux positif)',
    (key) => {
      expect((redact({ [key]: 'ok' }) as Record<string, unknown>)[key]).toBe('ok');
    }
  );

  it('masque « details » et « hint » d’une erreur Postgres (ils reprennent les valeurs de la ligne en cause)', () => {
    const out = redact({ error: { code: '23505', message: 'duplicate key', details: 'Key (cin)=(AB123456) already exists.', hint: 'valeur 0612345678' } });
    expect(JSON.stringify(out)).toContain('23505');
    expect(JSON.stringify(out)).not.toMatch(/AB123456|0612345678/);
  });

  it('masque en profondeur, dans les tableaux et les objets imbriqués', () => {
    const out = redact({ booking: { customer: { email: 'a@b.ma', phone: '0612345678' }, list: [{ token: 'x' }, { ok: 1 }] } });
    expect(JSON.stringify(out)).not.toMatch(/a@b\.ma|0612345678|"x"/);
    expect(JSON.stringify(out)).toContain('"ok":1');
  });
});

describe('redact — contenu des chaînes', () => {
  it('masque e-mails, jetons Bearer, JWT, clés API et numéros marocains dans un message libre', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk';
    const text = scrubString(
      `Échec pour sara@example.com tel 0612345678 / +212 6 12 34 56 78 avec Bearer abc.def-123 et ${jwt} et sk_live_abcdefghijklmnop1234`
    );
    expect(text).not.toMatch(/sara@example\.com|0612345678|12 34 56 78|abc\.def-123|eyJhbGci|sk_live_/);
    expect(text).toContain('[EMAIL]');
    expect(text).toContain('[PHONE]');
    expect(text).toContain('[JWT]');
  });

  it('masque les paramètres secrets d’une adresse', () => {
    expect(scrubString('GET /api/x?token=SECRET123&page=2&key=abc')).toBe('GET /api/x?token=[REDACTED]&page=2&key=[REDACTED]');
  });

  it('tronque les chaînes démesurées', () => {
    expect(scrubString('a'.repeat(5000)).length).toBeLessThan(2100);
  });

  it('pathOnly retire la requête et le fragment', () => {
    expect(pathOnly('https://clickdrive.ma/suivi/CD-2026-1?token=abc#x')).toBe('/suivi/CD-2026-1');
    expect(pathOnly('/api/bookings?email=a@b.ma')).toBe('/api/bookings');
  });
});

describe('redact — robustesse', () => {
  it('sérialise une Error sans fuite : message nettoyé, pile bornée, cause suivie', () => {
    const error = new Error('Connexion refusée pour sara@example.com', { cause: new Error('mot de passe=1234 pour user@x.io') });
    const out = redact(error) as { name: string; message: string; stack: string; cause: { message: string } };
    expect(out.name).toBe('Error');
    expect(out.message).toBe('Connexion refusée pour [EMAIL]');
    expect(out.cause.message).toContain('[EMAIL]');
    expect(out.stack.split('\n').length).toBeLessThanOrEqual(12);
    expect(JSON.stringify(out)).not.toMatch(/sara@example\.com|user@x\.io/);
  });

  it('supporte les références circulaires, les fonctions, les bigint et les dates', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    const out = redact({ a, fn: () => 1, big: BigInt(5), when: new Date('2026-12-08T10:00:00Z') }) as Record<string, unknown>;
    expect((out.a as Record<string, unknown>).self).toBe('[Circular]');
    expect(out.fn).toBeUndefined();
    expect(out.big).toBe('5');
    expect(out.when).toBe('2026-12-08T10:00:00.000Z');
  });

  it('borne la profondeur et le nombre de champs', () => {
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 20; i += 1) deep = { child: deep };
    expect(JSON.stringify(redact(deep))).toContain('Profondeur max');
    const wide = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(redact(wide) as object).length).toBeLessThanOrEqual(61);
  });

  it('laisse intacts les nombres, booléens, null et undefined', () => {
    expect(redact({ n: 3, b: false, z: null, u: undefined })).toEqual({ n: 3, b: false, z: null, u: undefined });
  });
});
