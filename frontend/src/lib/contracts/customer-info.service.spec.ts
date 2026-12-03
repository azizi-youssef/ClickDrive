import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResults: {} as Record<string, Record<string, unknown>>,
  missing: [] as Array<{ fieldKey: string; sourcePath: string; label: string }>,
  evaluations: [] as Array<{ agencyId: string; actorId: string | null; contractId: string }>,
  evaluateStatus: 'READY_FOR_GENERATION',
  emails: [] as Array<{ to: unknown; subject: string; html: string; text: string }>,
  emailStatus: 'sent' as 'sent' | 'skipped' | 'failed',
}));

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    from: (table: string) => {
      const api: Record<string, unknown> = {
        select: () => api,
        eq: () => api,
        neq: () => api,
        or: () => api,
        order: () => api,
        limit: () => api,
        maybeSingle: async () => ({ data: (mocks.tables[table] ?? [])[0] ?? null, error: null }),
      };
      return api;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      return { data: mocks.rpcResults[name] ?? { ok: true }, error: null };
    },
  }),
}));
vi.mock('./configuration.service', () => ({
  prepareResolution: vi.fn(async () => ({ resolved: { missingRequired: mocks.missing } })),
}));
vi.mock('./generation.service', () => ({
  generationService: {
    evaluate: vi.fn(async (agencyId: string, actorId: string | null, contractId: string) => {
      mocks.evaluations.push({ agencyId, actorId, contractId });
      return { status: mocks.evaluateStatus };
    }),
  },
}));
vi.mock('@/lib/email/send', () => ({
  sendEmail: vi.fn(async (message: { to: unknown; subject: string; html: string; text: string }) => {
    mocks.emails.push(message);
    if (mocks.emailStatus === 'sent') return { status: 'sent', id: 'e1' };
    if (mocks.emailStatus === 'skipped') return { status: 'skipped', reason: 'not_configured' };
    return { status: 'failed', error: 'x' };
  }),
}));

import { ContractServiceError } from './service-shared';
import { customerInfoService } from './customer-info.service';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const BOOKING = '44444444-4444-4444-8444-444444444444';
const REFERENCE = 'CD-2028-000123';

const PASSPORT = { fieldKey: 'passeport', sourcePath: 'customer.passport_number', label: 'N° de passeport' };
const CIN = { fieldKey: 'customer.cin', sourcePath: 'customer.cin', label: 'N° de CIN' };
const AGENCY_ADDRESS = { fieldKey: 'adresse_agence', sourcePath: 'agency.address', label: 'Adresse de l’agence' };

async function failureOf(promise: Promise<unknown>): Promise<ContractServiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ContractServiceError) return error;
    throw error;
  }
  throw new Error('Une erreur était attendue');
}

function seed(overrides: { status?: string; locale?: string; email?: string; events?: Row[] } = {}) {
  mocks.tables = {
    bookings: [
      {
        id: BOOKING,
        agency_id: AGENCY,
        reference: REFERENCE,
        customer_name: 'Karim Benali',
        customer_email: overrides.email ?? 'karim@client.test',
        customer_locale: overrides.locale ?? 'fr',
        end_date: '2028-03-08',
      },
    ],
    agencies: [{ name: 'Agence Nador' }],
    contracts: [{ id: CONTRACT, booking_id: BOOKING, status: overrides.status ?? 'PENDING_CUSTOMER_INFO', template_version_id: 'ver' }],
    contract_events: overrides.events ?? [],
  };
}

beforeEach(() => {
  mocks.tables = {};
  mocks.rpcCalls = [];
  mocks.rpcResults = {};
  mocks.missing = [PASSPORT, CIN];
  mocks.evaluations = [];
  mocks.evaluateStatus = 'READY_FOR_GENERATION';
  mocks.emails = [];
  mocks.emailStatus = 'sent';
  vi.stubEnv('BOOKING_LINK_SECRET', 'secret-de-test-contrats');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  seed();
});

describe('customerInfoService.getRequest', () => {
  it('ne demande que les champs obligatoires qui manquent et que le client peut compléter, dans sa langue, sans aucune valeur', async () => {
    const request = await customerInfoService.getRequest(REFERENCE);
    expect(request).toMatchObject({ reference: REFERENCE, locale: 'fr', agencyName: 'Agence Nador', closed: false, blockedByAgency: false });
    expect(request.fields.map((field) => field.path)).toEqual(['customer.passport_number', 'customer.cin']);
    expect(request.fields[0]).toMatchObject({ label: 'Numéro de passeport', kind: 'text' });
    expect(JSON.stringify(request)).not.toMatch(/karim|client\.test|Benali/i);

    seed({ locale: 'en' });
    expect((await customerInfoService.getRequest(REFERENCE)).fields[0].label).toBe('Passport number');
    seed({ locale: 'ar' });
    expect((await customerInfoService.getRequest(REFERENCE)).locale).toBe('ar');
    seed({ locale: 'es' });
    expect((await customerInfoService.getRequest(REFERENCE)).locale).toBe('en');
  });

  it('manque qui ne dépend pas du client (adresse de l’agence) : jamais demandé, signalé seulement', async () => {
    mocks.missing = [AGENCY_ADDRESS];
    const request = await customerInfoService.getRequest(REFERENCE);
    expect(request).toMatchObject({ fields: [], closed: true, blockedByAgency: true });
    mocks.missing = [PASSPORT, AGENCY_ADDRESS];
    expect(await customerInfoService.getRequest(REFERENCE)).toMatchObject({ blockedByAgency: true, closed: false });
  });

  it('rien à compléter, contrat déjà généré ou signé : dossier clos, aucune donnée', async () => {
    mocks.missing = [];
    expect(await customerInfoService.getRequest(REFERENCE)).toMatchObject({ closed: true, fields: [] });
    mocks.missing = [PASSPORT];
    for (const status of ['GENERATING', 'GENERATED', 'SIGNED', 'ARCHIVED']) {
      seed({ status });
      expect(await customerInfoService.getRequest(REFERENCE)).toMatchObject({ closed: true, fields: [], status });
    }
  });

  it('référence mal formée, réservation ou contrat inconnu : introuvable (404)', async () => {
    expect(await failureOf(customerInfoService.getRequest('x;drop'))).toMatchObject({ status: 404 });
    expect(await failureOf(customerInfoService.getRequest('A'.repeat(41)))).toMatchObject({ status: 404 });
    mocks.tables.bookings = [];
    expect(await failureOf(customerInfoService.getRequest(REFERENCE))).toMatchObject({ status: 404 });
    seed();
    mocks.tables.contracts = [];
    expect(await failureOf(customerInfoService.getRequest(REFERENCE))).toMatchObject({ status: 404 });
  });
});

describe('customerInfoService.submitByCustomer', () => {
  it('saisie valide : valeurs normalisées, rangées au bon endroit, acteur NULL, réévaluation par le serveur', async () => {
    const result = await customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': ' p 123 4567 ', 'customer.cin': 'ab123456' });
    expect(mocks.rpcCalls).toEqual([
      {
        name: 'contract_submit_customer_info',
        args: {
          p_booking_id: BOOKING,
          p_details: { passport_number: 'P1234567' },
          p_booking_fields: { cin: 'AB123456' },
          p_provided_by: 'CUSTOMER',
          p_actor_id: null,
        },
      },
    ]);
    expect(mocks.evaluations).toEqual([{ agencyId: AGENCY, actorId: null, contractId: CONTRACT }]);
    expect(result).toMatchObject({ status: 'READY_FOR_GENERATION', saved: 2 });
  });

  it('saisie partielle : le reste est toujours demandé', async () => {
    mocks.evaluateStatus = 'PENDING_CUSTOMER_INFO';
    const result = await customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': 'P1234567' });
    expect(result.status).toBe('PENDING_CUSTOMER_INFO');
    expect(result.request.closed).toBe(false);
  });

  it('champ non demandé (nom, e-mail, rôle, prototype) : refusé, rien n’est écrit', async () => {
    const error = await failureOf(
      customerInfoService.submitByCustomer(REFERENCE, {
        'customer.passport_number': 'P1234567',
        'customer.email': 'pirate@test.invalid',
        'customer.full_name': 'Autre',
        '__proto__': 'x',
        'customer.address': '5 rue des Orangers, Casablanca',
      })
    );
    expect(error).toMatchObject({ status: 422, code: 'VALIDATION_FAILED' });
    expect((error.details as { errors: Record<string, string> }).errors).toMatchObject({
      'customer.email': 'NOT_REQUESTED',
      'customer.full_name': 'NOT_REQUESTED',
      'customer.address': 'NOT_REQUESTED',
    });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('valeurs invalides : codes d’erreur par champ, rien n’est écrit', async () => {
    mocks.missing = [PASSPORT, { fieldKey: 'exp', sourcePath: 'customer.license_expiry_date', label: 'Expiration' }];
    const error = await failureOf(
      customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': 'P1', 'customer.license_expiry_date': '2028-03-07' })
    );
    expect((error.details as { errors: Record<string, string> }).errors).toEqual({
      'customer.passport_number': 'INVALID',
      'customer.license_expiry_date': 'LICENSE_EXPIRES_BEFORE_RETURN',
    });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('corps vide, tableau ou non objet : refusé', async () => {
    for (const values of [{}, [], null, 'texte', 42]) {
      expect(await failureOf(customerInfoService.submitByCustomer(REFERENCE, values)), JSON.stringify(values)).toMatchObject({ status: 422 });
    }
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('contrat qui ne collecte plus : 409 avant toute écriture ; refus de la base reporté', async () => {
    seed({ status: 'GENERATED' });
    expect(await failureOf(customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': 'P1234567' }))).toMatchObject({ status: 409, code: 'contract_not_collecting' });
    expect(mocks.rpcCalls).toEqual([]);

    seed();
    mocks.rpcResults.contract_submit_customer_info = { ok: false, code: 'contract_not_collecting' };
    expect(await failureOf(customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': 'P1234567' }))).toMatchObject({ status: 409 });
    expect(mocks.evaluations).toEqual([]);
  });

  it('échec de la réévaluation : la saisie reste enregistrée (aucune perte), le contrat garde son état', async () => {
    const { generationService } = await import('./generation.service');
    vi.mocked(generationService.evaluate).mockRejectedValueOnce(new ContractServiceError(503, 'STORAGE_UNAVAILABLE', 'indisponible'));
    const result = await customerInfoService.submitByCustomer(REFERENCE, { 'customer.passport_number': 'P1234567' });
    expect(result.status).toBe('PENDING_CUSTOMER_INFO');
    expect(mocks.rpcCalls).toHaveLength(1);
  });
});

describe('customerInfoService — côté agence', () => {
  it('saisie par l’agence : acteur transmis, mêmes champs et validations', async () => {
    await customerInfoService.submitByAgency(AGENCY, ACTOR, CONTRACT, { 'customer.passport_number': 'P1234567' });
    expect(mocks.rpcCalls[0].args).toMatchObject({ p_provided_by: 'AGENCY', p_actor_id: ACTOR });
    expect(await failureOf(customerInfoService.submitByAgency(AGENCY, ACTOR, CONTRACT, { 'customer.phone': '0600000000' }))).toMatchObject({ status: 422 });
  });

  it('contrat d’une autre agence : introuvable', async () => {
    mocks.tables.contracts = [];
    expect(await failureOf(customerInfoService.getRequestForAgency(AGENCY, CONTRACT))).toMatchObject({ status: 404 });
    expect(await failureOf(customerInfoService.submitByAgency(AGENCY, ACTOR, CONTRACT, { 'customer.passport_number': 'P1234567' }))).toMatchObject({ status: 404 });
  });
});

describe('customerInfoService.requestFromCustomer', () => {
  it('e-mail envoyé dans la langue du client avec le lien signé et les libellés demandés (aucune valeur), puis événement journalisé', async () => {
    const result = await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma');
    expect(result).toEqual({ sent: true });
    expect(mocks.emails).toHaveLength(1);
    const [email] = mocks.emails;
    expect(email.to).toBe('karim@client.test');
    expect(email.text).toMatch(/https:\/\/clickdrive\.ma\/contrat\/CD-2028-000123\?exp=\d+&sig=[\w-]+/);
    expect(email.text).toContain('Numéro de passeport');
    expect(email.html).not.toMatch(/P1234567/);
    expect(email.subject).toContain(REFERENCE);
    expect(mocks.rpcCalls).toEqual([
      { name: 'contract_log_event', args: { p_contract_id: CONTRACT, p_actor_id: ACTOR, p_event_type: 'CUSTOMER_INFO_REQUESTED', p_metadata: { channel: 'email', fields: 2 } } },
    ]);
  });

  it('client arabe : e-mail en arabe, lecture droite-à-gauche', async () => {
    seed({ locale: 'ar' });
    await customerInfoService.requestFromCustomer(AGENCY, null, CONTRACT, 'https://clickdrive.ma');
    expect(mocks.emails[0].html).toContain('dir="rtl"');
    expect(mocks.emails[0].text).toContain('رقم جواز السفر');
    expect(mocks.rpcCalls[0].args.p_actor_id).toBeNull();
  });

  it('pas de renvoi avant 10 minutes ; au-delà, nouvel envoi', async () => {
    seed({ events: [{ created_at: new Date(Date.now() - 3 * 60_000).toISOString() }] });
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'RECENTLY_REQUESTED' });
    expect(mocks.emails).toEqual([]);
    seed({ events: [{ created_at: new Date(Date.now() - 30 * 60_000).toISOString() }] });
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: true });
  });

  it('rien à collecter, client sans e-mail réel (adresse de substitution), e-mail non configuré ou en échec : aucun événement journalisé', async () => {
    mocks.missing = [AGENCY_ADDRESS];
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'NOTHING_TO_COLLECT' });

    mocks.missing = [PASSPORT];
    seed({ email: '212600000000@clickdrive.ma' });
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'NO_EMAIL' });

    seed();
    mocks.emailStatus = 'skipped';
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'EMAIL_NOT_CONFIGURED' });
    mocks.emailStatus = 'failed';
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'EMAIL_FAILED' });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('sans secret de signature : aucun lien, aucun envoi ; contrat qui ne collecte plus : 409', async () => {
    vi.stubEnv('BOOKING_LINK_SECRET', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(await customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma')).toEqual({ sent: false, reason: 'LINK_UNAVAILABLE' });
    seed({ status: 'SIGNED' });
    expect(await failureOf(customerInfoService.requestFromCustomer(AGENCY, ACTOR, CONTRACT, 'https://clickdrive.ma'))).toMatchObject({ status: 409 });
  });
});
