import { describe, expect, it } from 'vitest';
import { CUSTOMER_INFO_COPY, copyLocale } from './customer-info-copy';
import { COLLECTIBLE_FIELDS, collectibleField, validateCollectible, type ValidationContext } from './customer-info-fields';
import { fieldDefinition } from './fields';

const context: ValidationContext = { today: '2028-03-05', rentalEnd: '2028-03-08' };
const check = (path: string, raw: unknown, ctx: ValidationContext = context) => validateCollectible(path, raw, ctx);

describe('champs collectables', () => {
  it('liste fermée : uniquement des données d’identité du registre, jamais le nom, le contact, l’agence, le véhicule ou la réservation', () => {
    for (const field of COLLECTIBLE_FIELDS) {
      expect(fieldDefinition(field.path), field.path).toBeDefined();
      expect(field.path.startsWith('customer.'), field.path).toBe(true);
    }
    for (const path of ['customer.full_name', 'customer.phone', 'customer.email', 'agency.name', 'vehicle.brand', 'booking.total_price', '__proto__']) {
      expect(collectibleField(path), path).toBeUndefined();
      expect(check(path, 'x')).toEqual({ ok: false, code: 'INVALID' });
    }
  });

  it('chaque champ a ses textes dans les trois langues', () => {
    for (const locale of ['fr', 'en', 'ar'] as const) {
      for (const field of COLLECTIBLE_FIELDS) expect(CUSTOMER_INFO_COPY[locale].fields[field.path]?.label, `${locale} ${field.path}`).toBeTruthy();
      for (const code of ['REQUIRED', 'INVALID', 'FUTURE_DATE', 'TOO_OLD', 'UNDERAGE', 'LICENSE_EXPIRES_BEFORE_RETURN'] as const) {
        expect(CUSTOMER_INFO_COPY[locale].errors[code], `${locale} ${code}`).toBeTruthy();
      }
    }
    expect([copyLocale('fr'), copyLocale('ar'), copyLocale('en'), copyLocale('es'), copyLocale('de'), copyLocale('nl'), copyLocale(null), copyLocale('zz')]).toEqual([
      'fr', 'ar', 'en', 'en', 'en', 'en', 'fr', 'fr',
    ]);
  });
});

describe('validateCollectible', () => {
  it('passeport, CIN, permis : espaces retirés, majuscules, format contrôlé', () => {
    expect(check('customer.passport_number', ' p 123 4567 ')).toEqual({ ok: true, value: 'P1234567' });
    expect(check('customer.passport_number', 'P1')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.passport_number', 'P12;DROP TABLE')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.cin', 'ab 123456')).toEqual({ ok: true, value: 'AB123456' });
    expect(check('customer.cin', '12')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.license_number', '25/123456')).toEqual({ ok: true, value: '25/123456' });
    expect(check('customer.license_number', '<script>')).toEqual({ ok: false, code: 'INVALID' });
  });

  it('absent ou vide : obligatoire ; valeur non textuelle : invalide', () => {
    for (const raw of ['', '   ', '\u0000‮']) expect(check('customer.address', raw)).toEqual({ ok: false, code: 'REQUIRED' });
    for (const raw of [null, undefined, 42, {}, ['x']]) expect(check('customer.address', raw)).toEqual({ ok: false, code: 'INVALID' });
  });

  it('adresse, pays, catégorie de permis : assainis et bornés', () => {
    expect(check('customer.address', '  5 rue des Orangers,\n Casablanca ')).toEqual({ ok: true, value: '5 rue des Orangers, Casablanca' });
    expect(check('customer.address', 'abc')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.address', '{{agency.name}} 12 rue du Port')).toEqual({ ok: true, value: 'agency.name 12 rue du Port' });
    expect(check('customer.country', 'Côte d’Ivoire')).toEqual({ ok: true, value: 'Côte d’Ivoire' });
    expect(check('customer.country', 'مصر')).toEqual({ ok: true, value: 'مصر' });
    expect(check('customer.country', '12345')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.license_category', 'a1')).toEqual({ ok: true, value: 'A1' });
    expect(check('customer.license_category', '!!')).toEqual({ ok: false, code: 'INVALID' });
  });

  it('date de délivrance du permis : pas dans le futur, pas avant 1950, date réelle', () => {
    expect(check('customer.license_issue_date', '2015-06-01')).toEqual({ ok: true, value: '2015-06-01' });
    expect(check('customer.license_issue_date', '2028-03-06')).toEqual({ ok: false, code: 'FUTURE_DATE' });
    expect(check('customer.license_issue_date', '1949-12-31')).toEqual({ ok: false, code: 'TOO_OLD' });
    expect(check('customer.license_issue_date', '2015-02-30')).toEqual({ ok: false, code: 'INVALID' });
    expect(check('customer.license_issue_date', '01/06/2015')).toEqual({ ok: false, code: 'INVALID' });
  });

  it('date de naissance : majeur (18 ans révolus) et pas plus de 100 ans', () => {
    expect(check('customer.birth_date', '1990-04-12')).toEqual({ ok: true, value: '1990-04-12' });
    expect(check('customer.birth_date', '2012-01-01')).toEqual({ ok: false, code: 'UNDERAGE' });
    expect(check('customer.birth_date', '2010-03-06')).toEqual({ ok: false, code: 'UNDERAGE' });
    // 18 ans révolus exactement ce jour-là : majeur
    expect(check('customer.birth_date', '2010-03-05')).toEqual({ ok: true, value: '2010-03-05' });
    expect(check('customer.birth_date', '1900-01-01')).toEqual({ ok: false, code: 'TOO_OLD' });
    // Né un 29 février : majeur seulement à partir du 1er mars d'une année non bissextile (lecture prudente)
    expect(check('customer.birth_date', '2008-02-29', { today: '2026-02-28', rentalEnd: null })).toEqual({ ok: false, code: 'UNDERAGE' });
    expect(check('customer.birth_date', '2008-02-29', { today: '2026-03-01', rentalEnd: null })).toEqual({ ok: true, value: '2008-02-29' });
  });

  it('expiration du permis : valable jusqu’à la restitution du véhicule', () => {
    expect(check('customer.license_expiry_date', '2033-01-31')).toEqual({ ok: true, value: '2033-01-31' });
    expect(check('customer.license_expiry_date', '2028-03-08')).toEqual({ ok: true, value: '2028-03-08' });
    expect(check('customer.license_expiry_date', '2028-03-07')).toEqual({ ok: false, code: 'LICENSE_EXPIRES_BEFORE_RETURN' });
    expect(check('customer.license_expiry_date', '2020-01-01')).toEqual({ ok: false, code: 'LICENSE_EXPIRES_BEFORE_RETURN' });
    expect(check('customer.license_expiry_date', '2090-01-01')).toEqual({ ok: false, code: 'INVALID' });
    // Sans date de restitution connue : valable aujourd'hui au moins
    expect(check('customer.license_expiry_date', '2028-03-04', { today: '2028-03-05', rentalEnd: null })).toEqual({ ok: false, code: 'LICENSE_EXPIRES_BEFORE_RETURN' });
  });
});
