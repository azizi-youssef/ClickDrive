import { describe, expect, it } from 'vitest';
import { buildContractData } from './contract-data';
import { applyFieldCustomization, customizationSchema, emptyCustomization, orphanFieldSettings, readCustomization } from './customization';
import {
  analyzePlaceholders,
  extractPlaceholders,
  formatFieldValue,
  maskForPreview,
  renderPlaceholders,
  resolveFields,
  sanitizeText,
  validateMappings,
  type FieldMapping,
} from './engine';
import { CONTRACT_FIELDS, FORMATS_BY_TYPE, fieldDefinition, isKnownFieldPath } from './fields';

const def = (path: string) => fieldDefinition(path)!;
/** Les formateurs utilisent des espaces insécables : on les normalise pour comparer */
const plain = (value: string | null | undefined) => (value ?? '').replace(/[  ]/g, ' ');
const mapping = (fieldKey: string, sourcePath: string, extra: Partial<FieldMapping> = {}): FieldMapping => ({
  fieldKey,
  sourcePath,
  mappingType: 'PLACEHOLDER',
  required: false,
  ...extra,
});

describe('registre des champs (liste blanche)', () => {
  it('contient tous les champs prévus par le cahier des charges', () => {
    const expected = [
      'agency.name', 'agency.address', 'agency.phone', 'agency.email', 'agency.legal_information',
      'customer.full_name', 'customer.cin', 'customer.passport_number', 'customer.address', 'customer.phone', 'customer.email',
      'customer.license_number', 'customer.license_issue_date', 'customer.license_category',
      'vehicle.brand', 'vehicle.model', 'vehicle.registration', 'vehicle.type',
      'booking.reference', 'booking.start_date', 'booking.end_date', 'booking.pickup_location', 'booking.return_location',
      'booking.daily_price', 'booking.duration', 'booking.total_price', 'booking.deposit',
      'vehicle.fuel_type', 'booking.contract_date',
    ];
    for (const path of expected) expect(isKnownFieldPath(path), path).toBe(true);
  });

  it('refuse tout chemin hors registre : prototype, propriété imbriquée, donnée interne, valeur non textuelle', () => {
    for (const path of ['__proto__', 'constructor', 'toString', 'customer.__proto__', 'customer.cin.length', 'agency.password', 'booking.commission_rate', 'vehicle.documents', '', 'CUSTOMER.CIN']) {
      expect(isKnownFieldPath(path), path).toBe(false);
    }
    for (const value of [null, undefined, 42, {}, ['customer.cin']]) expect(isKnownFieldPath(value)).toBe(false);
  });

  it('chaque champ a un format par défaut autorisé et les chemins respectent la forme imposée par la base', () => {
    for (const field of CONTRACT_FIELDS) {
      expect(field.path).toMatch(/^(agency|customer|vehicle|booking)\.[a-z_]{1,60}$/);
      expect(FORMATS_BY_TYPE[field.type].length).toBeGreaterThan(0);
    }
    // Les champs d'identité du client sont tous marqués sensibles
    for (const path of ['customer.cin', 'customer.passport_number', 'customer.address', 'customer.license_number', 'customer.phone', 'customer.email']) {
      expect(def(path).sensitive, path).toBe(true);
    }
  });
});

describe('assainissement et formatage', () => {
  it('assainit : contrôles, surcharges bidirectionnelles, accolades, espaces ; borne la longueur', () => {
    expect(sanitizeText('  Ali\u0000 ‮benali‬\n\tKarim  ')).toBe('Ali benali Karim');
    expect(sanitizeText('{{agency.name}} Dupont')).toBe('agency.name Dupont');
    expect(sanitizeText('x'.repeat(1000))).toHaveLength(300);
    // Un nom arabe est conservé tel quel
    expect(sanitizeText('محمد  العلوي')).toBe('محمد العلوي');
  });

  it('dates : numérique et longue, chiffres latins même en arabe ; une date impossible est « invalide », pas inventée', () => {
    expect(formatFieldValue(def('booking.start_date'), '2028-03-05', 'date_numeric', 'fr')).toEqual({ text: '05/03/2028', invalid: false });
    expect(formatFieldValue(def('booking.start_date'), '2028-03-05', 'date_long', 'fr').text).toMatch(/^dimanche 5 mars 2028$/);
    expect(formatFieldValue(def('booking.start_date'), '2028-03-05', 'date_numeric', 'ar').text).toMatch(/2028/);
    expect(formatFieldValue(def('booking.start_date'), '2028-02-30', 'date_numeric', 'fr')).toEqual({ text: null, invalid: true });
    expect(formatFieldValue(def('booking.start_date'), 'demain', 'date_numeric', 'fr')).toEqual({ text: null, invalid: true });
    expect(formatFieldValue(def('booking.start_date'), 20280305, 'date_numeric', 'fr')).toEqual({ text: null, invalid: true });
  });

  it('montants : entiers sans décimales, centimes à deux décimales, jamais négatifs ; durée avec pluriel', () => {
    expect(plain(formatFieldValue(def('booking.total_price'), 1700, 'currency', 'fr').text)).toBe('1 700 DH');
    expect(plain(formatFieldValue(def('booking.total_price'), 1700.5, 'currency', 'fr').text)).toBe('1 700,50 DH');
    expect(plain(formatFieldValue(def('booking.total_price'), 1700, 'number', 'fr').text)).toBe('1 700');
    expect(formatFieldValue(def('booking.total_price'), -5, 'currency', 'fr')).toEqual({ text: null, invalid: true });
    expect(formatFieldValue(def('booking.total_price'), Number.NaN, 'currency', 'fr')).toEqual({ text: null, invalid: true });
    expect(formatFieldValue(def('booking.duration'), 1, 'days', 'fr').text).toBe('1 jour');
    expect(formatFieldValue(def('booking.duration'), 3, 'days', 'fr').text).toBe('3 jours');
    expect(formatFieldValue(def('booking.duration'), 3, 'days', 'en').text).toBe('3 days');
  });

  it('absence : null et chaîne vide donnent « absent », jamais une valeur par défaut', () => {
    for (const raw of [null, undefined, '', '   ']) expect(formatFieldValue(def('customer.cin'), raw, 'text', 'fr')).toEqual({ text: null, invalid: false });
    expect(formatFieldValue(def('customer.cin'), 'ab123456', 'upper', 'fr').text).toBe('AB123456');
  });

  it('aperçu : les données sensibles sont masquées, les autres affichées', () => {
    expect(maskForPreview(def('customer.cin'), 'AB123456')).toMatch(/^•+56$/);
    expect(maskForPreview(def('customer.cin'), 'AB123456')).not.toContain('AB1234');
    expect(maskForPreview(def('customer.license_category'), 'B')).toBe('••••');
    expect(maskForPreview(def('vehicle.brand'), 'Dacia')).toBe('Dacia');
  });
});

describe('validateMappings', () => {
  it('correspondances valides par format de document', () => {
    expect(validateMappings([mapping('locataire', 'customer.full_name'), mapping('customer.cin', 'customer.cin')], 'DOCX')).toEqual([]);
    expect(
      validateMappings([mapping('nom', 'customer.full_name', { mappingType: 'ACROFORM_FIELD', target: { fieldName: 'Nom du locataire' } })], 'PDF_ACROFORM')
    ).toEqual([]);
    expect(
      validateMappings(
        [mapping('nom', 'customer.full_name', { mappingType: 'OVERLAY', target: { page: 1, x: 80, y: 600, width: 200, height: 14 } })],
        'PDF_OVERLAY'
      )
    ).toEqual([]);
  });

  it('refuse source inconnue, clé invalide ou dupliquée, format incompatible, type de correspondance incompatible', () => {
    const codes = (mappings: FieldMapping[], format: 'DOCX' | 'PDF_ACROFORM' | 'PDF_OVERLAY' = 'DOCX') => validateMappings(mappings, format).map((issue) => issue.code);
    expect(codes([mapping('x', 'customer.__proto__')])).toEqual(['SOURCE_UNKNOWN']);
    expect(codes([mapping('x', 'agency.password')])).toEqual(['SOURCE_UNKNOWN']);
    expect(codes([mapping('mauvais nom!', 'customer.cin')])).toEqual(['FIELD_KEY_INVALID']);
    expect(codes([mapping('a', 'customer.cin'), mapping('a', 'customer.phone')])).toEqual(['FIELD_KEY_DUPLICATE']);
    expect(codes([mapping('debut', 'booking.start_date', { format: 'currency' })])).toEqual(['FORMAT_NOT_ALLOWED']);
    expect(codes([mapping('nom', 'customer.full_name', { format: 'date_long' })])).toEqual(['FORMAT_NOT_ALLOWED']);
    expect(codes([mapping('nom', 'customer.full_name')], 'PDF_OVERLAY')).toEqual(['MAPPING_TYPE_MISMATCH']);
    expect(codes([mapping('nom', 'customer.full_name', { mappingType: 'OVERLAY', target: { page: 1, x: 1, y: 1, width: 10, height: 10 } })])).toEqual(['MAPPING_TYPE_MISMATCH']);
  });

  it('une clé qui porte le nom d’un chemin ClickDrive ne peut pas désigner une autre donnée', () => {
    const issues = validateMappings([mapping('customer.cin', 'agency.name')], 'DOCX');
    expect(issues.map((issue) => issue.code)).toEqual(['KEY_PATH_CONFLICT']);
  });

  it('cibles de surimpression et de formulaire : page, taille, police et nom de champ contrôlés', () => {
    const overlay = (target: Record<string, unknown>) =>
      validateMappings([mapping('n', 'customer.full_name', { mappingType: 'OVERLAY', target })], 'PDF_OVERLAY').map((issue) => issue.code);
    expect(overlay({})).toEqual(['TARGET_INVALID']);
    expect(overlay({ page: 0, x: 1, y: 1, width: 50, height: 10 })).toEqual(['TARGET_INVALID']);
    expect(overlay({ page: 1, x: 1, y: 1, width: 50, height: 10, fontSize: 90 })).toEqual(['TARGET_INVALID']);
    expect(overlay({ page: 1, x: 1, y: 1, width: 50, height: 10, script: 'alert(1)' })).toEqual(['TARGET_INVALID']);
    expect(overlay({ page: 1, x: 1, y: 1, width: 50, height: 10, align: 'right', overflow: 'shrink' })).toEqual([]);
    expect(
      validateMappings([mapping('n', 'customer.full_name', { mappingType: 'ACROFORM_FIELD', target: {} })], 'PDF_ACROFORM').map((issue) => issue.code)
    ).toEqual(['TARGET_INVALID']);
  });
});

describe('variables et résolution', () => {
  it('extrait les variables sans doublon et analyse : explicites, implicites (chemin ClickDrive), inconnues', () => {
    expect(extractPlaceholders('Je soussigné {{ customer.full_name }}, CIN {{customer.cin}} ; {{customer.cin}} ; {{ locataire }} ; {pas une variable}')).toEqual([
      'customer.full_name',
      'customer.cin',
      'locataire',
    ]);
    const analysis = analyzePlaceholders(['locataire', 'customer.cin', 'inconnue', '__proto__'], [mapping('locataire', 'customer.full_name')]);
    expect(analysis.implicit.map((m) => m.fieldKey)).toEqual(['customer.cin']);
    expect(analysis.implicit[0]).toMatchObject({ sourcePath: 'customer.cin', required: false });
    expect(analysis.unknown).toEqual(['inconnue', '__proto__']);
  });

  it('une variable inconnue n’est jamais évaluée : vide dans le texte et rapportée ; pas d’accès au prototype', () => {
    const values = { nom: 'Karim' };
    expect(renderPlaceholders('Bonjour {{nom}}, {{constructor}} {{__proto__}} {{toString}} {{autre}}', values)).toEqual({
      text: 'Bonjour Karim,    ',
      unknown: ['constructor', '__proto__', 'toString', 'autre'],
    });
  });

  it('une donnée manquante reste vide (jamais inventée) et est signalée, obligatoire ou non', () => {
    const data = buildContractData({
      agency: { name: 'Agence Nador' },
      booking: { customer_name: 'Karim Benali', start_date: '2028-03-05', total_price: '1700.00' },
      vehicle: { brand: 'Dacia', model: 'Logan' },
      details: null,
    });
    const resolved = resolveFields(
      [
        mapping('locataire', 'customer.full_name', { required: true }),
        mapping('cin', 'customer.cin', { required: true }),
        mapping('passeport', 'customer.passport_number'),
        mapping('depart', 'booking.start_date', { format: 'date_numeric' }),
        mapping('total', 'booking.total_price', { format: 'currency' }),
        mapping('fin', 'booking.end_date', { required: true }),
      ],
      data,
      'fr'
    );
    expect(resolved.values).toMatchObject({ locataire: 'Karim Benali', cin: '', passeport: '', depart: '05/03/2028', fin: '' });
    expect(plain(resolved.values.total)).toBe('1 700 DH');
    expect(resolved.missing.map((m) => [m.fieldKey, m.required, m.reason])).toEqual([
      ['cin', true, 'missing'],
      ['passeport', false, 'missing'],
      ['fin', true, 'missing'],
    ]);
    expect(resolved.missingRequired.map((m) => m.fieldKey)).toEqual(['cin', 'fin']);
  });

  it('une valeur saisie par un client ne peut pas injecter de variable ni usurper l’affichage', () => {
    const data = buildContractData({
      agency: {},
      booking: { customer_name: '{{agency.name}} ‮evil' },
      vehicle: {},
      details: null,
    });
    const resolved = resolveFields([mapping('nom', 'customer.full_name')], data, 'fr');
    expect(resolved.values.nom).toBe('agency.name evil');
    expect(resolved.values.nom).not.toContain('{');
  });
});

describe('données du contrat', () => {
  const sources = {
    agency: { name: 'Agence Nador', address: '12 rue Hassan II, Nador', phone: '0536000000', email: 'contact@agence.test' },
    booking: {
      reference: 'CD-2028-000123',
      first_name: 'Karim',
      last_name: 'Benali',
      customer_name: 'K. Benali',
      customer_email: 'karim@client.test',
      customer_phone: '0600000000',
      cin: 'AB123456',
      birth_date: '1990-04-12',
      customer_country: 'Maroc',
      license_number: 'P-998877',
      license_expiry: '2031-01-31',
      start_date: '2028-03-05',
      end_date: '2028-03-08',
      pickup_time: '10:00',
      dropoff_time: '18:00',
      pickup_location: 'Aéroport Nador Al-Aroui',
      dropoff_location: 'Nador centre',
      total_days: 3,
      daily_price: '300.00',
      total_price: '900.00',
      deposit_amount: '3000.00',
    },
    vehicle: { brand: 'Dacia', model: 'Logan', year: 2025, license_plate: '12345-A-50', vehicle_type: 'CAR' },
    details: { passport_number: 'P1234567', customer_address: '5 rue des Orangers, Casablanca', license_issue_date: '2015-06-01', license_category: 'B' },
  };

  it('ne produit que les champs du registre, avec les valeurs des sources de confiance', () => {
    const data = buildContractData(sources);
    expect(Object.keys(data).sort()).toEqual(CONTRACT_FIELDS.map((field) => field.path).sort());
    expect(data).toMatchObject({
      'customer.full_name': 'Karim Benali',
      'customer.cin': 'AB123456',
      'customer.passport_number': 'P1234567',
      'customer.license_category': 'B',
      'vehicle.registration': '12345-A-50',
      'vehicle.type': 'Voiture',
      'booking.reference': 'CD-2028-000123',
      'booking.duration': 3,
      'booking.total_price': 900,
      'booking.deposit': 3000,
      'agency.legal_information': null,
    });
  });

  it('moto, nom de repli, absence : aucune valeur fabriquée', () => {
    const data = buildContractData({
      ...sources,
      booking: { ...sources.booking, first_name: null, last_name: null, cin: null, deposit_amount: null },
      vehicle: { ...sources.vehicle, vehicle_type: 'MOTORCYCLE', license_plate: ' ' },
      details: null,
    });
    expect(data['vehicle.type']).toBe('Moto');
    expect(data['customer.full_name']).toBe('K. Benali');
    expect(data['customer.cin']).toBeNull();
    expect(data['vehicle.registration']).toBeNull();
    expect(data['booking.deposit']).toBeNull();
    expect(data['customer.passport_number']).toBeNull();
  });

  it('les coordonnées saisies pour le modèle priment sur le profil de l’agence ; sinon le profil s’applique', () => {
    const customization = customizationSchema.parse({ agencyInfo: { name: 'Agence Premium SARL', phone: '', legalInformation: 'RC 12345 — ICE 001234567890123' } });
    const data = buildContractData({ ...sources, customization });
    expect(data['agency.name']).toBe('Agence Premium SARL');
    expect(data['agency.phone']).toBe('0536000000');
    expect(data['agency.legal_information']).toBe('RC 12345 — ICE 001234567890123');
  });
});

describe('personnalisation', () => {
  it('valeurs par défaut et lecture tolérante d’une configuration illisible', () => {
    expect(emptyCustomization()).toMatchObject({ schemaVersion: 1, logo: { include: false }, fields: {}, optionalSections: [], signatureZones: [], additionalInfo: [] });
    expect(readCustomization({ schemaVersion: 99, pirate: true })).toEqual(emptyCustomization());
    expect(readCustomization(null)).toEqual(emptyCustomization());
  });

  it('assainit les textes, refuse les champs inconnus et les adresses e-mail invalides', () => {
    const parsed = customizationSchema.parse({
      agencyInfo: { name: ' Agence\u0000 {{x}} ', legalInformation: 'RC 1\r\n\r\n\r\nICE 2‮' },
      additionalInfo: [{ key: 'assurance', label: 'Assurance', value: 'Tous risques {{x}}' }],
    });
    expect(parsed.agencyInfo.name).toBe('Agence x');
    expect(parsed.agencyInfo.legalInformation).toBe('RC 1\n\nICE 2');
    expect(parsed.additionalInfo[0].value).toBe('Tous risques x');
    expect(customizationSchema.safeParse({ script: 'x' }).success).toBe(false);
    expect(customizationSchema.safeParse({ agencyInfo: { email: 'pas-un-email' } }).success).toBe(false);
    expect(customizationSchema.safeParse({ agencyInfo: { email: '' } }).success).toBe(true);
    expect(customizationSchema.safeParse({ signatureZones: [{ id: 's1', label: 'Locataire', page: 1, x: 10, y: 10, width: 5, height: 5 }] }).success).toBe(false);
    expect(customizationSchema.safeParse({ fields: { 'clé invalide!': { visible: true } } }).success).toBe(false);
  });

  it('champ masqué = absent et jamais obligatoire ; champ marqué obligatoire = bloquant ; les correspondances d’origine sont intactes', () => {
    const base = [mapping('cin', 'customer.cin'), mapping('passeport', 'customer.passport_number', { required: true }), mapping('nom', 'customer.full_name')];
    const customization = customizationSchema.parse({ fields: { passeport: { visible: false }, nom: { required: true } } });
    const applied = applyFieldCustomization(base, customization);
    expect(applied.map((m) => [m.fieldKey, m.required])).toEqual([
      ['cin', false],
      ['nom', true],
    ]);
    expect(base[2].required).toBe(false);
  });

  it('signale les réglages de champs qui ne correspondent à rien', () => {
    const customization = customizationSchema.parse({ fields: { cin: { required: true }, fantome: { visible: false } } });
    expect(orphanFieldSettings([mapping('cin', 'customer.cin')], [], customization)).toEqual(['fantome']);
    expect(orphanFieldSettings([], ['customer.cin'], customizationSchema.parse({ fields: { 'customer.cin': { required: true } } }))).toEqual([]);
  });
});
