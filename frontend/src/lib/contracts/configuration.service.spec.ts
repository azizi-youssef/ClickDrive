import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResult: { ok: true, mappings: 0, clauses: 0 } as Record<string, unknown>,
  files: {} as Record<string, Uint8Array>,
}));

function chain(table: string) {
  const rows = () => mocks.tables[table] ?? [];
  const api: Record<string, unknown> = {
    select: () => api,
    eq: () => api,
    order: () => api,
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (resolve: (value: { data: Row[]; error: null }) => unknown) => resolve({ data: rows(), error: null }),
  };
  return api;
}

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    from: (table: string) => chain(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      return { data: mocks.rpcResult, error: null };
    },
    storage: {
      from: () => ({
        download: async (path: string) => {
          const bytes = mocks.files[path];
          return bytes ? { data: new Blob([bytes as BlobPart]), error: null } : { data: null, error: { message: 'not found' } };
        },
      }),
    },
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => null }));

import { configurationService } from './configuration.service';
import { ContractServiceError } from './service-shared';
import { contractTemplatesService } from './templates.service';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const VERSION = '44444444-4444-4444-8444-444444444444';
const BOOKING = '55555555-5555-4555-8555-555555555555';
const PATH = `templates/${AGENCY}/${TEMPLATE}/${VERSION}/original`;

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function docx(text: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    'word/document.xml': strToU8(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  });
}

function versionRow(format: string, bytes: Uint8Array | null, extra: Row = {}): Row {
  return {
    id: VERSION,
    original_file_path: PATH,
    original_file_name: format === 'DOCX' ? 'contrat.docx' : 'contrat.pdf',
    original_file_sha256: bytes ? sha(bytes) : 'a'.repeat(64),
    file_format: format,
    page_count: 2,
    finalized_at: null,
    customization_config: {},
    ...extra,
  };
}

async function failureOf(promise: Promise<unknown>): Promise<ContractServiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ContractServiceError) return error;
    throw error;
  }
  throw new Error('Une erreur était attendue');
}

const issuesOf = (error: ContractServiceError) => (error.details as { issues: Array<{ fieldKey?: string; message: string }> }).issues;

const base = () => ({
  mappings: [{ fieldKey: 'locataire', sourcePath: 'customer.full_name', mappingType: 'PLACEHOLDER', required: true, format: 'upper' }],
  clauses: [{ title: 'Carburant', content: 'Niveau identique au départ pour {{booking.reference}}', enabled: true }],
  customization: { schemaVersion: 1 },
});

beforeEach(() => {
  mocks.tables = {};
  mocks.rpcCalls = [];
  mocks.rpcResult = { ok: true, mappings: 1, clauses: 1 };
  mocks.files = {};
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('configurationService.save', () => {
  it('version finalisée : refusée avant tout appel à la base', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null, { finalized_at: '2028-01-01T00:00:00Z' })];
    expect(await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, base()))).toMatchObject({ status: 409, code: 'version_finalized' });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('version ou modèle d’une autre agence : introuvable', async () => {
    mocks.tables.agency_contract_template_versions = [];
    expect(await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, base()))).toMatchObject({ status: 404 });
  });

  it('chemins hors liste blanche, formats et types incompatibles : 422 avec la liste des problèmes, rien d’enregistré', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null)];
    const input = base();
    input.mappings = [
      { fieldKey: 'a', sourcePath: 'customer.__proto__', mappingType: 'PLACEHOLDER', required: false, format: undefined as never },
      { fieldKey: 'b', sourcePath: 'booking.start_date', mappingType: 'PLACEHOLDER', required: false, format: 'currency' },
      { fieldKey: 'c', sourcePath: 'customer.cin', mappingType: 'OVERLAY', required: false, format: undefined as never },
    ];
    const error = await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, input));
    expect(error).toMatchObject({ status: 422, code: 'CONFIGURATION_INVALID' });
    expect(issuesOf(error).map((issue) => issue.fieldKey)).toEqual(['a', 'b', 'c']);
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('clause avec une variable inconnue, réglage de champ orphelin, champ superflu : refusés', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null)];
    const unknownVariable = { ...base(), clauses: [{ title: 'Assurance', content: 'Voir {{contrat.secret}} et {{constructor}}', enabled: true }] };
    const e1 = await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, unknownVariable));
    expect(issuesOf(e1).map((issue) => issue.message).join(' ')).toMatch(/contrat\.secret[\s\S]*constructor/);

    const orphan = { ...base(), customization: { schemaVersion: 1, fields: { fantome: { visible: false } } } };
    expect(issuesOf(await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, orphan)))[0]).toMatchObject({ fieldKey: 'fantome' });

    const extra = { ...base(), agencyId: '99999999-9999-4999-8999-999999999999' };
    expect(await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, extra))).toMatchObject({ status: 422 });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('enregistrement : cibles normalisées, format rangé dans la cible, clauses assainies et ordonnées, acteur et agence de l’URL', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('PDF_OVERLAY', null)];
    const input = {
      mappings: [
        {
          fieldKey: 'nom',
          sourcePath: 'customer.full_name',
          mappingType: 'OVERLAY',
          required: true,
          format: 'upper',
          target: { page: 1, x: 80, y: 600, width: 200, height: 14 },
        },
      ],
      clauses: [
        { title: ' Carburant ', content: 'Ligne 1\u0000\r\n\r\n\r\nLigne 2 {{booking.reference}}', enabled: true },
        { title: 'Dépôt', content: 'Caution {{nom}}', enabled: false, origin: 'ORIGINAL', contentModified: true, confirmModification: true },
      ],
      customization: { schemaVersion: 1, agencyInfo: { name: ' Agence {{x}} ' } },
    };
    mocks.rpcResult = { ok: true, mappings: 1, clauses: 2 };
    expect(await configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, input)).toEqual({ mappings: 1, clauses: 2 });

    const call = mocks.rpcCalls[0];
    expect(call.name).toBe('contract_version_save_configuration');
    expect(call.args).toMatchObject({ p_agency_id: AGENCY, p_version_id: VERSION, p_actor_id: ACTOR });
    expect(call.args.p_mappings).toEqual([
      {
        fieldKey: 'nom',
        sourcePath: 'customer.full_name',
        mappingType: 'OVERLAY',
        required: true,
        target: { page: 1, x: 80, y: 600, width: 200, height: 14, fontSize: 10, align: 'left', maxLines: 1, overflow: 'error', rtl: false, format: 'upper' },
      },
    ]);
    const clauses = call.args.p_clauses as Array<Record<string, unknown>>;
    expect(clauses.map((clause) => [clause.title, clause.position, clause.enabled])).toEqual([
      ['Carburant', 0, true],
      ['Dépôt', 1, false],
    ]);
    // Les variables {{...}} bien formées sont conservées (validées contre la liste blanche) ; toute autre accolade est retirée
    expect(clauses[0].content).toBe('Ligne 1\n\nLigne 2 {{booking.reference}}');
    expect((call.args.p_customization as { agencyInfo: { name: string } }).agencyInfo.name).toBe('Agence x');
  });

  it('clause d’origine modifiée sans confirmation : refus de la base reporté en 422 clair', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null)];
    mocks.rpcResult = { ok: false, code: 'modification_not_confirmed', title: 'Assurance' };
    const error = await failureOf(configurationService.save(AGENCY, ACTOR, TEMPLATE, VERSION, base()));
    expect(error).toMatchObject({ status: 422, code: 'modification_not_confirmed' });
    expect(error.message).toContain('Assurance');
  });
});

describe('configurationService.previewForBooking', () => {
  const booking: Row = {
    id: BOOKING,
    vehicle_id: 'veh-1',
    reference: 'CD-2028-000123',
    customer_name: 'Karim Benali',
    customer_email: 'karim@client.test',
    customer_phone: '0600000000',
    cin: 'AB123456',
    start_date: '2028-03-05',
    end_date: '2028-03-08',
    total_days: 3,
    total_price: '900.00',
  };

  function seed(vehicleType = 'CAR') {
    mocks.tables.agency_contract_template_versions = [versionRow('PDF_OVERLAY', null)];
    mocks.tables.agency_contract_templates = [{ vehicle_type: 'CAR', language: 'fr' }];
    mocks.tables.agency_contract_field_mappings = [
      { field_key: 'nom', source_path: 'customer.full_name', mapping_type: 'OVERLAY', required: true, target_configuration: { page: 1, x: 1, y: 1, width: 50, height: 10 } },
      { field_key: 'cin', source_path: 'customer.cin', mapping_type: 'OVERLAY', required: true, target_configuration: { page: 1, x: 1, y: 20, width: 50, height: 10 } },
      { field_key: 'passeport', source_path: 'customer.passport_number', mapping_type: 'OVERLAY', required: true, target_configuration: { page: 1, x: 1, y: 40, width: 50, height: 10 } },
      { field_key: 'debut', source_path: 'booking.start_date', mapping_type: 'OVERLAY', required: false, target_configuration: { page: 1, x: 1, y: 60, width: 50, height: 10, format: 'date_long' } },
    ];
    mocks.tables.bookings = [booking];
    mocks.tables.agencies = [{ name: 'Agence Nador', address: 'Nador', phone: '0536', email: 'a@a.test' }];
    mocks.tables.vehicles = [{ brand: 'Dacia', model: 'Logan', year: 2025, license_plate: '1-A-1', vehicle_type: vehicleType }];
    mocks.tables.contract_customer_details = [];
  }

  it('réservation d’une autre agence : introuvable', async () => {
    seed();
    mocks.tables.bookings = [];
    expect(await failureOf(configurationService.previewForBooking(AGENCY, TEMPLATE, VERSION, BOOKING))).toMatchObject({ status: 404 });
  });

  it('champs renseignés, manquants et obligatoires manquants ; données sensibles masquées ; jamais de valeur inventée', async () => {
    seed();
    const result = await configurationService.previewForBooking(AGENCY, TEMPLATE, VERSION, BOOKING);
    const byKey = Object.fromEntries(result.fields.map((field) => [field.fieldKey, field]));
    expect(byKey.nom).toMatchObject({ status: 'ok', sensitive: true });
    expect(byKey.nom.preview).not.toContain('Karim');
    expect(byKey.cin.preview).toMatch(/^•+56$/);
    expect(byKey.passeport).toMatchObject({ status: 'missing', preview: null, required: true });
    expect(byKey.debut).toMatchObject({ status: 'ok', sensitive: false });
    expect(byKey.debut.preview).toMatch(/dimanche 5 mars 2028/);
    expect(result.missingRequired).toEqual([{ fieldKey: 'passeport', label: 'N° de passeport' }]);
    expect(result.ready).toBe(false);
    expect(result.vehicleTypeMatches).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/AB123456|karim@client|0600000000/);
  });

  it('prêt quand rien d’obligatoire ne manque ; un véhicule d’un autre type que le modèle bloque', async () => {
    seed();
    mocks.tables.contract_customer_details = [{ passport_number: 'P1234567', customer_address: null, license_issue_date: null, license_category: null }];
    expect((await configurationService.previewForBooking(AGENCY, TEMPLATE, VERSION, BOOKING)).ready).toBe(true);
    seed('MOTORCYCLE');
    mocks.tables.contract_customer_details = [{ passport_number: 'P1234567' }];
    const mismatch = await configurationService.previewForBooking(AGENCY, TEMPLATE, VERSION, BOOKING);
    expect(mismatch).toMatchObject({ vehicleTypeMatches: false, ready: false });
  });
});

describe('finalisation : cohérence de la configuration avant de figer une version', () => {
  function seedDocx(text: string, mappings: Row[], clauses: Row[] = []) {
    const bytes = docx(text);
    mocks.files[PATH] = bytes;
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', bytes)];
    mocks.tables.agency_contract_field_mappings = mappings;
    mocks.tables.contract_clauses = clauses;
  }
  const docxMapping = (fieldKey: string, sourcePath: string): Row => ({
    field_key: fieldKey,
    source_path: sourcePath,
    mapping_type: 'PLACEHOLDER',
    required: false,
    target_configuration: {},
  });

  it('variable inconnue dans le document : bloque et la nomme ; la version n’est pas figée', async () => {
    seedDocx('Locataire {{locataire}} — assurance {{police_assurance}}', [docxMapping('locataire', 'customer.full_name')]);
    const error = await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION));
    expect(error).toMatchObject({ status: 422, code: 'CONFIGURATION_INVALID' });
    expect(issuesOf(error)).toEqual([expect.objectContaining({ fieldKey: 'police_assurance' })]);
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('variables toutes connues (explicites ou chemin ClickDrive direct) : la version est figée par la fonction SQL', async () => {
    seedDocx('Locataire {{locataire}} CIN {{customer.cin}}', [docxMapping('locataire', 'customer.full_name')]);
    await contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION);
    expect(mocks.rpcCalls.map((call) => call.name)).toEqual(['contract_template_version_finalize']);
  });

  it('document sans aucune variable ni correspondance : bloque', async () => {
    seedDocx('Contrat sans variable', []);
    const error = await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION));
    expect(issuesOf(error)[0].message).toMatch(/aucune variable/);
  });

  it('clause avec une variable inconnue : bloque', async () => {
    seedDocx('Locataire {{locataire}}', [docxMapping('locataire', 'customer.full_name')], [{ title: 'Assurance', content: 'Voir {{inconnue}}' }]);
    expect(issuesOf(await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION)))[0].message).toMatch(/Assurance.*inconnue/);
  });

  it('document d’origine altéré (empreinte différente de celle enregistrée) : refus, jamais figé', async () => {
    seedDocx('Locataire {{locataire}}', [docxMapping('locataire', 'customer.full_name')]);
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null)];
    const error = await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION));
    expect(error).toMatchObject({ status: 500, code: 'ORIGINAL_ALTERED' });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it('PDF AcroForm : le champ du formulaire doit exister ; PDF ordinaire : la page doit exister', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    pdf.getForm().createTextField('Nom').addToPage(page, { x: 10, y: 10, width: 100, height: 20 });
    const bytes = await pdf.save();
    mocks.files[PATH] = bytes;
    mocks.tables.agency_contract_template_versions = [versionRow('PDF_ACROFORM', bytes)];
    mocks.tables.contract_clauses = [];
    const acro = (fieldName: string): Row => ({
      field_key: 'nom',
      source_path: 'customer.full_name',
      mapping_type: 'ACROFORM_FIELD',
      required: false,
      target_configuration: { fieldName },
    });
    mocks.tables.agency_contract_field_mappings = [acro('Prenom')];
    expect(issuesOf(await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION)))[0].message).toMatch(/« Prenom » n’existe pas/);
    mocks.tables.agency_contract_field_mappings = [acro('Nom')];
    await contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION);
    expect(mocks.rpcCalls.map((call) => call.name)).toEqual(['contract_template_version_finalize']);

    mocks.rpcCalls = [];
    mocks.tables.agency_contract_template_versions = [versionRow('PDF_OVERLAY', bytes, { page_count: 1 })];
    mocks.tables.agency_contract_field_mappings = [
      { field_key: 'nom', source_path: 'customer.full_name', mapping_type: 'OVERLAY', required: false, target_configuration: { page: 3, x: 1, y: 1, width: 50, height: 10 } },
    ];
    expect(issuesOf(await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION)))[0].message).toMatch(/Page 3 hors du document/);
  });

  it('version déjà finalisée : 409 sans relire le document', async () => {
    mocks.tables.agency_contract_template_versions = [versionRow('DOCX', null, { finalized_at: '2028-01-01T00:00:00Z' })];
    expect(await failureOf(contractTemplatesService.finalize(AGENCY, ACTOR, TEMPLATE, VERSION))).toMatchObject({ status: 409, code: 'already_finalized' });
  });
});
