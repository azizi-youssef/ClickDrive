import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { AGENCY_ROLE_CONTRACT_PERMISSIONS, CONTRACT_PERMISSIONS } from '@clickdrive/shared/roles';
import { asRole, createTestDatabase, errorOf } from './harness';

/**
 * Migrations 20261202000100 / 200 / 300 : contrats de location multi-agences.
 * Isolation entre agences, droits par rôle, immuabilité des versions et des contrats signés,
 * idempotence, machine à états et stockage privé — exécutés sur un vrai PostgreSQL (PGlite) sous les rôles Supabase.
 */

const ID = {
  superAdmin: '00000000-0000-4000-8000-0000000003f1',
  adminA: '00000000-0000-4000-8000-0000000003a1',
  managerA: '00000000-0000-4000-8000-0000000003a2',
  agentA: '00000000-0000-4000-8000-0000000003a3',
  viewerA: '00000000-0000-4000-8000-0000000003a4',
  revokedA: '00000000-0000-4000-8000-0000000003a5',
  adminB: '00000000-0000-4000-8000-0000000003b1',
  agencyA: '30000000-0000-4000-8000-00000000000a',
  agencyB: '30000000-0000-4000-8000-00000000000b',
  carA: '31000000-0000-4000-8000-00000000000a',
  motoA: '31000000-0000-4000-8000-00000000000b',
  carB: '31000000-0000-4000-8000-00000000000c',
} as const;

type Json = Record<string, unknown> & { ok?: boolean; code?: string };

let counter = 0;
const sha = (seed: string) => seed.repeat(64).slice(0, 64);

async function call(db: PGlite, sql: string, params: unknown[] = []): Promise<Json> {
  const { rows } = await db.query<{ result: Json }>(`SELECT ${sql} AS result`, params);
  return rows[0].result;
}

async function createBooking(db: PGlite, vehicleId: string, agencyId: string, status = 'APPROVED'): Promise<string> {
  counter += 1;
  const id = `32000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  const ref = `CD-2027-8${String(counter).padStart(5, '0')}`;
  await db.query(
    `INSERT INTO public.bookings (id, booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email,
       customer_phone, start_date, end_date, total_days, daily_price, total_price, deposit_amount, status, customer_locale)
     VALUES ($1, $2, $2, $3, $4, 'Client', 'client@test.invalid', '0600000000',
       ('2028-01-01'::date + $5::int), ('2028-01-04'::date + $5::int), 3, 300, 900, 3000, $6, 'fr')`,
    [id, ref, vehicleId, agencyId, counter * 10, status]
  );
  return id;
}

/** Modèle + version finalisée (et éventuellement active) pour une agence */
async function createTemplate(
  db: PGlite,
  agencyId: string,
  actorId: string,
  options: { vehicleType?: string; language?: string; activate?: boolean; finalize?: boolean } = {}
): Promise<{ templateId: string; versionId: string }> {
  counter += 1;
  const vehicleType = options.vehicleType ?? 'CAR';
  const language = options.language ?? 'fr';
  const { rows: t } = await db.query<{ id: string }>(
    `INSERT INTO public.agency_contract_templates (agency_id, name, vehicle_type, language, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [agencyId, `Contrat ${counter}`, vehicleType, language, actorId]
  );
  const templateId = t[0].id;
  const { rows: v } = await db.query<{ id: string }>(
    `INSERT INTO public.agency_contract_template_versions
       (template_id, agency_id, version_number, original_file_path, original_file_name, original_file_sha256,
        original_file_size, file_format, created_by)
     VALUES ($1, $2, 1, $3, 'contrat.docx', $4, 12345, 'DOCX', $5) RETURNING id`,
    [templateId, agencyId, `templates/${agencyId}/${templateId}/v1/original`, sha('a'), actorId]
  );
  const versionId = v[0].id;
  if (options.finalize !== false) {
    const result = await call(db, `public.contract_template_version_finalize($1, $2)`, [versionId, actorId]);
    expect(result.ok).toBe(true);
    if (options.activate) {
      const active = await call(db, `public.contract_template_set_active($1, $2, $3)`, [templateId, versionId, actorId]);
      expect(active.ok).toBe(true);
    }
  }
  return { templateId, versionId };
}

const transition = (db: PGlite, contractId: string, to: string, actor: string | null, expected: string, extra: Record<string, unknown> = {}) =>
  call(db, `public.contract_transition($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [
    contractId,
    to,
    actor,
    expected,
    extra.path ?? null,
    extra.sha ?? null,
    extra.size ?? null,
    extra.reason ?? null,
    extra.errorCode ?? null,
    extra.snapshot ?? null,
    extra.missing ?? null,
  ]);

async function status(db: PGlite, contractId: string): Promise<string> {
  const { rows } = await db.query<{ status: string }>(`SELECT status FROM public.contracts WHERE id = $1`, [contractId]);
  return rows[0].status;
}

describe('Contrats de location multi-agences', () => {
  let db: PGlite;
  let tplCarA: { templateId: string; versionId: string };
  let tplMotoA: { templateId: string; versionId: string };
  let tplCarB: { templateId: string; versionId: string };

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;

    const users: [string, string][] = [
      [ID.superAdmin, 'super.ct@test.invalid'],
      [ID.adminA, 'admin.a.ct@test.invalid'],
      [ID.managerA, 'manager.a.ct@test.invalid'],
      [ID.agentA, 'agent.a.ct@test.invalid'],
      [ID.viewerA, 'viewer.a.ct@test.invalid'],
      [ID.revokedA, 'revoked.a.ct@test.invalid'],
      [ID.adminB, 'admin.b.ct@test.invalid'],
    ];
    for (const [id, email] of users) await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    await db.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.superAdmin]);

    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [ID.agencyA, 'Agence A', 'ct-a', 'cta@test.invalid']);
    await db.query(agency, [ID.agencyB, 'Agence B', 'ct-b', 'ctb@test.invalid']);

    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [ID.agencyA, ID.adminA, 'agency_admin']);
    await db.query(member, [ID.agencyA, ID.managerA, 'agency_manager']);
    await db.query(member, [ID.agencyA, ID.agentA, 'agency_agent']);
    await db.query(member, [ID.agencyA, ID.viewerA, 'viewer']);
    await db.query(member, [ID.agencyB, ID.adminB, 'agency_admin']);
    await db.query(
      `INSERT INTO public.agency_members (agency_id, user_id, role, status, revoked_at) VALUES ($1, $2, 'agency_admin', 'REVOKED', now())`,
      [ID.agencyA, ID.revokedA]
    );

    const car = `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
                 VALUES ($1, $2, $3, 'Dacia', 'Logan', $4, 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`;
    await db.query(car, [ID.carA, ID.agencyA, 'CT-A1', 'ct-car-a']);
    await db.query(car, [ID.carB, ID.agencyB, 'CT-B1', 'ct-car-b']);
    await db.query(
      `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published, vehicle_type, engine_cc)
       VALUES ($1, $2, 'CT-A2', 'Yamaha', 'NMAX', 'ct-moto-a', 2025, 'Scooter', 'AUTOMATIC', 'GASOLINE', 200, true, 'MOTORCYCLE', 125)`,
      [ID.motoA, ID.agencyA]
    );

    tplCarA = await createTemplate(db, ID.agencyA, ID.adminA, { activate: true });
    tplMotoA = await createTemplate(db, ID.agencyA, ID.adminA, { vehicleType: 'MOTORCYCLE', activate: true });
    tplCarB = await createTemplate(db, ID.agencyB, ID.adminB, { activate: true });
  });

  afterAll(async () => {
    await db?.close();
  });

  describe('permissions', () => {
    it('la matrice en base correspond au miroir TypeScript, et le Super Admin n’y figure pas', async () => {
      const { rows } = await db.query<{ role_key: string; permission_key: string }>(
        `SELECT role_key, permission_key FROM public.role_permissions WHERE permission_key LIKE 'contracts.%' ORDER BY 1, 2`
      );
      const byRole: Record<string, string[]> = {};
      for (const row of rows) (byRole[row.role_key] ??= []).push(row.permission_key);
      for (const [role, expected] of Object.entries(AGENCY_ROLE_CONTRACT_PERMISSIONS)) {
        expect([...(byRole[role] ?? [])].sort()).toEqual([...expected].sort());
      }
      expect(byRole['super_admin']).toBeUndefined();
      const { rows: perms } = await db.query<{ permission_key: string }>(
        `SELECT permission_key FROM public.permissions WHERE permission_key LIKE 'contracts.%' ORDER BY 1`
      );
      expect(perms.map((p) => p.permission_key)).toEqual([...CONTRACT_PERMISSIONS].sort());
    });

    it('has_agency_permission : membre selon son rôle ; Super Admin, lecteur, membre révoqué et étranger refusés', async () => {
      const check = (user: string, agency: string, permission: string) =>
        asRole(db, 'authenticated', user, async (tx) =>
          (await tx.query<{ ok: boolean }>(`SELECT public.has_agency_permission($1, $2) AS ok`, [agency, permission])).rows[0].ok
        );
      expect(await check(ID.adminA, ID.agencyA, 'contracts.manage')).toBe(true);
      expect(await check(ID.managerA, ID.agencyA, 'contracts.generate')).toBe(true);
      expect(await check(ID.managerA, ID.agencyA, 'contracts.manage')).toBe(false);
      expect(await check(ID.agentA, ID.agencyA, 'contracts.sign')).toBe(true);
      expect(await check(ID.agentA, ID.agencyA, 'contracts.archive')).toBe(false);
      expect(await check(ID.viewerA, ID.agencyA, 'contracts.read')).toBe(false);
      expect(await check(ID.revokedA, ID.agencyA, 'contracts.read')).toBe(false);
      expect(await check(ID.adminB, ID.agencyA, 'contracts.read')).toBe(false);
      expect(await check(ID.superAdmin, ID.agencyA, 'contracts.read')).toBe(false);
      // Les droits globaux du Super Admin sur le reste de la plateforme sont inchangés
      expect(await check(ID.superAdmin, ID.agencyA, 'bookings.read')).toBe(true);
    });
  });

  describe('isolation et confidentialité (RLS)', () => {
    const templatesSeenBy = (user: string) =>
      asRole(db, 'authenticated', user, async (tx) =>
        (await tx.query<{ agency_id: string }>(`SELECT DISTINCT agency_id FROM public.agency_contract_templates`)).rows.map((r) => r.agency_id)
      );

    it('chaque agence ne lit que ses modèles ; lecteur, membre révoqué, Super Admin et anonyme n’en lisent aucun', async () => {
      expect(await templatesSeenBy(ID.adminA)).toEqual([ID.agencyA]);
      expect(await templatesSeenBy(ID.agentA)).toEqual([ID.agencyA]);
      expect(await templatesSeenBy(ID.adminB)).toEqual([ID.agencyB]);
      expect(await templatesSeenBy(ID.viewerA)).toEqual([]);
      expect(await templatesSeenBy(ID.revokedA)).toEqual([]);
      expect(await templatesSeenBy(ID.superAdmin)).toEqual([]);
      expect(await errorOf(asRole(db, 'anon', null, (tx) => tx.query(`SELECT id FROM public.agency_contract_templates`)))).toMatch(/permission denied/i);
    });

    it('aucune écriture directe par une session, même administrateur de l’agence', async () => {
      const error = await errorOf(
        asRole(db, 'authenticated', ID.adminA, (tx) =>
          tx.query(`INSERT INTO public.agency_contract_templates (agency_id, name, vehicle_type, language) VALUES ($1, 'Pirate', 'CAR', 'en')`, [ID.agencyA])
        )
      );
      expect(error).toMatch(/permission denied/i);
      expect(
        await errorOf(asRole(db, 'authenticated', ID.adminA, (tx) => tx.query(`UPDATE public.agency_contract_templates SET status = 'ARCHIVED'`)))
      ).toMatch(/permission denied/i);
    });

    it('les informations client complémentaires et l’instantané des données ne sont lisibles par aucune session', async () => {
      expect(await errorOf(asRole(db, 'authenticated', ID.adminA, (tx) => tx.query(`SELECT * FROM public.contract_customer_details`)))).toMatch(
        /permission denied/i
      );
      expect(
        await errorOf(asRole(db, 'authenticated', ID.adminA, (tx) => tx.query(`SELECT contract_data_snapshot FROM public.contracts`)))
      ).toMatch(/permission denied/i);
    });

    it('les fonctions transactionnelles sont réservées au serveur', async () => {
      const denied = await errorOf(
        asRole(db, 'authenticated', ID.adminA, (tx) =>
          tx.query(`SELECT public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, tplCarA.versionId, ID.adminA])
        )
      );
      expect(denied).toMatch(/permission denied/i);
      expect(
        await errorOf(asRole(db, 'anon', null, (tx) => tx.query(`SELECT public.contract_create_for_booking($1, $2)`, [ID.carA, ID.adminA])))
      ).toMatch(/permission denied/i);
    });
  });

  describe('versions de modèle', () => {
    it('une version finalisée est immuable : modification, suppression et nouveaux champs refusés', async () => {
      expect(await errorOf(db.query(`UPDATE public.agency_contract_template_versions SET change_summary = 'x' WHERE id = $1`, [tplCarA.versionId]))).toMatch(
        /CONTRACT_VERSION_IMMUTABLE/
      );
      expect(await errorOf(db.query(`DELETE FROM public.agency_contract_template_versions WHERE id = $1`, [tplCarA.versionId]))).toMatch(
        /CONTRACT_VERSION_IMMUTABLE/
      );
      expect(
        await errorOf(
          db.query(
            `INSERT INTO public.agency_contract_field_mappings (template_version_id, agency_id, field_key, source_path, mapping_type)
             VALUES ($1, $2, 'client', 'customer.full_name', 'PLACEHOLDER')`,
            [tplCarA.versionId, ID.agencyA]
          )
        )
      ).toMatch(/CONTRACT_VERSION_IMMUTABLE/);
      expect(
        await errorOf(
          db.query(`INSERT INTO public.contract_clauses (template_version_id, agency_id, title, content, position) VALUES ($1, $2, 'T', 'C', 0)`, [
            tplCarA.versionId,
            ID.agencyA,
          ])
        )
      ).toMatch(/CONTRACT_VERSION_IMMUTABLE/);
    });

    it('un brouillon se configure (champs, clauses), son fichier d’origine reste intangible, puis il se finalise une seule fois', async () => {
      const draft = await createTemplate(db, ID.agencyA, ID.adminA, { language: 'en', finalize: false });
      await db.query(
        `INSERT INTO public.agency_contract_field_mappings (template_version_id, agency_id, field_key, source_path, mapping_type, required)
         VALUES ($1, $2, 'client', 'customer.full_name', 'PLACEHOLDER', true)`,
        [draft.versionId, ID.agencyA]
      );
      await db.query(`UPDATE public.agency_contract_template_versions SET change_summary = 'Brouillon' WHERE id = $1`, [draft.versionId]);
      expect(
        await errorOf(db.query(`UPDATE public.agency_contract_template_versions SET original_file_path = 'templates/autre/chemin/original' WHERE id = $1`, [draft.versionId]))
      ).toMatch(/CONTRACT_VERSION_ORIGINAL_IMMUTABLE/);
      // Chemin source hors liste blanche refusé par la forme imposée en base
      expect(
        await errorOf(
          db.query(
            `INSERT INTO public.agency_contract_field_mappings (template_version_id, agency_id, field_key, source_path, mapping_type)
             VALUES ($1, $2, 'x', 'customer.__proto__.constructor', 'PLACEHOLDER')`,
            [draft.versionId, ID.agencyA]
          )
        )
      ).toMatch(/check constraint/i);

      expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [draft.versionId, ID.agentA])).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [draft.versionId, ID.adminB])).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [draft.versionId, ID.adminA])).toMatchObject({ ok: true });
      expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [draft.versionId, ID.adminA])).toMatchObject({ ok: false, code: 'already_finalized' });
      expect(await errorOf(db.query(`DELETE FROM public.agency_contract_field_mappings WHERE template_version_id = $1`, [draft.versionId]))).toMatch(
        /CONTRACT_VERSION_IMMUTABLE/
      );
    });

    it('une clause d’origine modifiée exige une confirmation explicite tracée', async () => {
      const draft = await createTemplate(db, ID.agencyA, ID.adminA, { language: 'es', finalize: false });
      const insert = (confirmed: boolean) =>
        db.query(
          `INSERT INTO public.contract_clauses (template_version_id, agency_id, title, content, position, origin, content_modified, modification_confirmed_by, modification_confirmed_at)
           VALUES ($1, $2, 'Assurance', 'Texte', $3, 'ORIGINAL', true, $4, $5)`,
          [draft.versionId, ID.agencyA, confirmed ? 1 : 0, confirmed ? ID.adminA : null, confirmed ? new Date().toISOString() : null]
        );
      expect(await errorOf(insert(false))).toMatch(/check constraint/i);
      expect(await errorOf(insert(true))).toBeNull();
    });
  });

  describe('activation et sélection du modèle', () => {
    it('un seul modèle actif par agence, type de véhicule et langue : l’ancien est désactivé, jamais deux actifs', async () => {
      const replacement = await createTemplate(db, ID.agencyA, ID.adminA, { finalize: true });
      expect(
        await errorOf(db.query(`UPDATE public.agency_contract_templates SET status = 'ACTIVE', active_version_id = $2 WHERE id = $1`, [replacement.templateId, replacement.versionId]))
      ).toMatch(/uq_agency_contract_templates_active|duplicate key/i);

      const result = await call(db, `public.contract_template_set_active($1, $2, $3)`, [replacement.templateId, replacement.versionId, ID.adminA]);
      expect(result).toMatchObject({ ok: true, replacedTemplateId: tplCarA.templateId });
      const { rows } = await db.query<{ id: string; status: string }>(
        `SELECT id, status FROM public.agency_contract_templates WHERE agency_id = $1 AND vehicle_type = 'CAR' AND language = 'fr'`,
        [ID.agencyA]
      );
      expect(rows.filter((r) => r.status === 'ACTIVE').map((r) => r.id)).toEqual([replacement.templateId]);
      // Retour au modèle précédent pour la suite
      await call(db, `public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, tplCarA.versionId, ID.adminA]);
    });

    it('activation refusée : version non finalisée, version d’un autre modèle, droit manquant, autre agence', async () => {
      const draft = await createTemplate(db, ID.agencyA, ID.adminA, { language: 'de', finalize: false });
      expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [draft.templateId, draft.versionId, ID.adminA])).toMatchObject({
        ok: false,
        code: 'version_not_finalized',
      });
      expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, tplMotoA.versionId, ID.adminA])).toMatchObject({
        ok: false,
        code: 'version_not_finalized',
      });
      expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, tplCarA.versionId, ID.managerA])).toMatchObject({
        ok: false,
        code: 'forbidden',
      });
      expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, tplCarA.versionId, ID.adminB])).toMatchObject({
        ok: false,
        code: 'forbidden',
      });
      expect(
        await errorOf(db.query(`UPDATE public.agency_contract_templates SET status = 'ACTIVE', active_version_id = $2 WHERE id = $1`, [draft.templateId, draft.versionId]))
      ).toMatch(/CONTRACT_VERSION_NOT_FINALIZED/);
    });

    it('règle de sélection : langue exacte, sinon unique modèle actif du type, sinon ambigu ou absent', async () => {
      expect(await call(db, `public.resolve_contract_template($1, 'CAR', 'fr')`, [ID.agencyA])).toMatchObject({ ok: true, match: 'EXACT', templateId: tplCarA.templateId });
      // Une seule langue active pour les motos : repli explicite et signalé
      expect(await call(db, `public.resolve_contract_template($1, 'MOTORCYCLE', 'ar')`, [ID.agencyA])).toMatchObject({
        ok: true,
        match: 'ONLY_ACTIVE',
        templateId: tplMotoA.templateId,
      });
      // Deux langues actives pour les voitures : jamais de choix arbitraire
      const english = await createTemplate(db, ID.agencyA, ID.adminA, { language: 'en', activate: true });
      expect(await call(db, `public.resolve_contract_template($1, 'CAR', 'ar')`, [ID.agencyA])).toMatchObject({ ok: false, code: 'ambiguous_template' });
      expect(await call(db, `public.resolve_contract_template($1, 'CAR', 'en')`, [ID.agencyA])).toMatchObject({ ok: true, templateId: english.templateId });
      expect(await call(db, `public.contract_template_deactivate($1, $2)`, [english.templateId, ID.adminA])).toMatchObject({ ok: true });
      // Aucun modèle pour une agence sans contrat : jamais celui d'une autre agence
      expect(await call(db, `public.resolve_contract_template($1, 'MOTORCYCLE', 'fr')`, [ID.agencyB])).toMatchObject({ ok: false, code: 'no_template' });
    });
  });

  describe('création et cycle de vie d’un contrat', () => {
    it('voiture et moto résolvent le bon modèle, la version exacte est conservée avec ses instantanés', async () => {
      const carBooking = await createBooking(db, ID.carA, ID.agencyA);
      const motoBooking = await createBooking(db, ID.motoA, ID.agencyA);
      const car = await call(db, `public.contract_create_for_booking($1, $2)`, [carBooking, ID.agentA]);
      const moto = await call(db, `public.contract_create_for_booking($1, $2)`, [motoBooking, ID.agentA]);
      expect(car).toMatchObject({ ok: true, created: true, status: 'PENDING_CUSTOMER_INFO' });
      expect(moto).toMatchObject({ ok: true, created: true });

      const { rows } = await db.query<{ id: string; template_id: string; template_version_id: string }>(
        `SELECT id, template_id, template_version_id FROM public.contracts WHERE id = ANY($1::uuid[]) ORDER BY created_at`,
        [[car.contractId, moto.contractId]]
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[car.contractId as string]).toMatchObject({ template_id: tplCarA.templateId, template_version_id: tplCarA.versionId });
      expect(byId[moto.contractId as string]).toMatchObject({ template_id: tplMotoA.templateId, template_version_id: tplMotoA.versionId });
    });

    it('idempotent : rejouer la demande renvoie le même contrat, sans doublon ni second événement de création', async () => {
      const booking = await createBooking(db, ID.carA, ID.agencyA);
      const first = await call(db, `public.contract_create_for_booking($1, $2, 'cle-idempotence-1')`, [booking, ID.adminA]);
      const again = await call(db, `public.contract_create_for_booking($1, $2, 'cle-idempotence-1')`, [booking, ID.managerA]);
      expect(again).toMatchObject({ ok: true, created: false, contractId: first.contractId, reference: first.reference });
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.contracts WHERE booking_id = $1`, [booking]);
      expect(rows[0].n).toBe(1);
      const { rows: events } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.contract_events WHERE contract_id = $1 AND event_type = 'CONTRACT_CREATED'`,
        [first.contractId]
      );
      expect(events[0].n).toBe(1);
      // Un second contrat vivant pour la même réservation est refusé par la base
      expect(
        await errorOf(
          db.query(
            `INSERT INTO public.contracts (agency_id, booking_id, template_id, template_version_id, contract_reference)
             VALUES ($1, $2, $3, $4, 'CTR-20280101-ABCDEF')`,
            [ID.agencyA, booking, tplCarA.templateId, tplCarA.versionId]
          )
        )
      ).toMatch(/uq_contracts_live_per_booking|duplicate key/i);
    });

    it('refus : autre agence, réservation non éligible, réservation inconnue, modèle d’un autre type de véhicule', async () => {
      const bookingA = await createBooking(db, ID.carA, ID.agencyA);
      expect(await call(db, `public.contract_create_for_booking($1, $2)`, [bookingA, ID.adminB])).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(db, `public.contract_create_for_booking($1, $2)`, [bookingA, ID.viewerA])).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(db, `public.contract_create_for_booking($1, $2)`, [bookingA, ID.superAdmin])).toMatchObject({ ok: false, code: 'forbidden' });
      const requested = await createBooking(db, ID.carA, ID.agencyA, 'REQUESTED');
      expect(await call(db, `public.contract_create_for_booking($1, $2)`, [requested, ID.adminA])).toMatchObject({ ok: false, code: 'booking_not_eligible' });
      expect(await call(db, `public.contract_create_for_booking($1, $2)`, ['33000000-0000-4000-8000-000000000000', ID.adminA])).toMatchObject({
        ok: false,
        code: 'not_found',
      });
      // Une moto ne peut pas recevoir un contrat de voiture, même en insérant directement
      const motoBooking = await createBooking(db, ID.motoA, ID.agencyA);
      expect(
        await errorOf(
          db.query(
            `INSERT INTO public.contracts (agency_id, booking_id, template_id, template_version_id, contract_reference)
             VALUES ($1, $2, $3, $4, 'CTR-20280101-ABCDE1')`,
            [ID.agencyA, motoBooking, tplCarA.templateId, tplCarA.versionId]
          )
        )
      ).toMatch(/CONTRACT_TEMPLATE_VEHICLE_TYPE_MISMATCH/);
      // Une réservation d'une autre agence ne peut pas être liée à un modèle de cette agence (clé composite)
      const bookingB = await createBooking(db, ID.carB, ID.agencyB);
      expect(
        await errorOf(
          db.query(
            `INSERT INTO public.contracts (agency_id, booking_id, template_id, template_version_id, contract_reference)
             VALUES ($1, $2, $3, $4, 'CTR-20280101-ABCDE2')`,
            [ID.agencyA, bookingB, tplCarA.templateId, tplCarA.versionId]
          )
        )
      ).toMatch(/foreign key|violates/i);
    });

    it('parcours complet jusqu’à l’archivage, avec empreintes, événements et audit', async () => {
      const booking = await createBooking(db, ID.carA, ID.agencyA);
      const created = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.agentA]);
      const id = created.contractId as string;
      const generatedPath = `generated/${ID.agencyA}/${booking}/${id}/contract-1.pdf`;
      const signedPath = `signed/${ID.agencyA}/${booking}/${id}/signed-contract.pdf`;

      // Informations client manquantes : impossible de passer à la génération
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: ['customer.cin'] })).toMatchObject({
        ok: false,
        code: 'missing_fields_remaining',
      });
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
      expect(await transition(db, id, 'GENERATING', ID.agentA, 'READY_FOR_GENERATION')).toMatchObject({ ok: false, code: 'snapshot_required' });
      expect(await transition(db, id, 'GENERATING', ID.agentA, 'READY_FOR_GENERATION', { snapshot: { customer: { full_name: 'Client' } } })).toMatchObject({ ok: true });
      // Fichier hors du dossier du contrat ou empreinte invalide : refusés
      expect(await transition(db, id, 'GENERATED', ID.agentA, 'GENERATING', { path: `generated/${ID.agencyB}/x/y/contract.pdf`, sha: sha('b') })).toMatchObject({
        ok: false,
        code: 'file_invalid',
      });
      expect(await transition(db, id, 'GENERATED', ID.agentA, 'GENERATING', { path: generatedPath, sha: 'pas-une-empreinte' })).toMatchObject({ ok: false, code: 'file_invalid' });
      expect(await transition(db, id, 'GENERATED', ID.agentA, 'GENERATING', { path: generatedPath, sha: sha('b'), size: 4096 })).toMatchObject({ ok: true });
      expect(await transition(db, id, 'UNDER_REVIEW', ID.managerA, 'GENERATED')).toMatchObject({ ok: true });
      expect(await transition(db, id, 'READY_FOR_SIGNATURE', ID.managerA, 'UNDER_REVIEW')).toMatchObject({ ok: true });

      // Générer ou télécharger ne vaut pas signature : la signature exige le fichier signé et le droit contracts.sign
      expect(await transition(db, id, 'SIGNED', ID.viewerA, 'READY_FOR_SIGNATURE', { path: signedPath, sha: sha('c') })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await transition(db, id, 'SIGNED', ID.agentA, 'READY_FOR_SIGNATURE')).toMatchObject({ ok: false, code: 'file_invalid' });
      expect(await transition(db, id, 'SIGNED', ID.agentA, 'READY_FOR_SIGNATURE', { path: signedPath, sha: sha('c') })).toMatchObject({ ok: true });

      // Contrat signé : plus de régénération, de remplacement de fichier ni de réécriture des données
      expect(await transition(db, id, 'READY_FOR_GENERATION', ID.adminA, 'SIGNED')).toMatchObject({ ok: false, code: 'invalid_transition' });
      for (const sql of [
        `UPDATE public.contracts SET generated_file_path = 'generated/x' WHERE id = $1`,
        `UPDATE public.contracts SET signed_file_sha256 = '${sha('d')}' WHERE id = $1`,
        `UPDATE public.contracts SET contract_data_snapshot = '{"customer":{}}' WHERE id = $1`,
        `UPDATE public.contracts SET template_version_id = '${tplCarB.versionId}' WHERE id = $1`,
        `UPDATE public.contracts SET status = 'GENERATING' WHERE id = $1`,
        `DELETE FROM public.contracts WHERE id = $1`,
      ]) {
        expect(await errorOf(db.query(sql, [id])), sql).toMatch(/CONTRACT_/);
      }

      // L'archivage exige contracts.archive
      expect(await transition(db, id, 'ARCHIVED', ID.agentA, 'SIGNED')).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await transition(db, id, 'ARCHIVED', ID.managerA, 'SIGNED')).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await transition(db, id, 'ARCHIVED', ID.adminA, 'SIGNED')).toMatchObject({ ok: true });
      expect(await status(db, id)).toBe('ARCHIVED');
      expect(await transition(db, id, 'VOIDED', ID.adminA, 'ARCHIVED', { reason: 'Erreur' })).toMatchObject({ ok: false, code: 'invalid_transition' });

      const { rows: events } = await db.query<{ event_type: string; to_status: string | null }>(
        `SELECT event_type, to_status FROM public.contract_events WHERE contract_id = $1 ORDER BY created_at, id`,
        [id]
      );
      expect(events.map((e) => e.event_type)).toEqual([
        'CONTRACT_CREATED',
        'CUSTOMER_INFO_COMPLETE',
        'GENERATION_STARTED',
        'CONTRACT_GENERATED',
        'REVIEW_STARTED',
        'MARKED_READY_FOR_SIGNATURE',
        'CONTRACT_SIGNED',
        'CONTRACT_ARCHIVED',
      ]);
      const { rows: audit } = await db.query<{ action: string }>(
        `SELECT action FROM public.audit_logs WHERE entity_type = 'contract' AND entity_id = $1 ORDER BY created_at`,
        [id]
      );
      expect(audit.map((a) => a.action)).toEqual(['CONTRACT_SIGNED', 'CONTRACT_ARCHIVED']);
      // Journal en ajout seul
      expect(await errorOf(db.query(`UPDATE public.contract_events SET event_type = 'AUTRE' WHERE contract_id = $1`, [id]))).toMatch(/CONTRACT_RECORDS_APPEND_ONLY/);
      expect(await errorOf(db.query(`DELETE FROM public.contract_events WHERE contract_id = $1`, [id]))).toMatch(/CONTRACT_RECORDS_APPEND_ONLY/);
    });

    it('échec de génération : réservation et modèle intacts, nouvelle tentative sans doublon, code d’erreur sans message interne', async () => {
      const booking = await createBooking(db, ID.carA, ID.agencyA);
      const id = (await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.agentA])).contractId as string;
      await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO');
      await transition(db, id, 'GENERATING', ID.agentA, 'READY_FOR_GENERATION', { snapshot: { booking: { reference: 'X' } } });
      // Deux générations simultanées : la seconde est refusée par la garde de statut
      expect(await transition(db, id, 'GENERATING', ID.managerA, 'READY_FOR_GENERATION', { snapshot: { a: 1 } })).toMatchObject({ ok: false, code: 'transition_conflict' });
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'GENERATING', { errorCode: 'RENDERER_UNAVAILABLE' })).toMatchObject({ ok: true });
      const { rows } = await db.query<{ status: string; last_error_code: string; generation_count: number }>(
        `SELECT status, last_error_code, generation_count FROM public.contracts WHERE id = $1`,
        [id]
      );
      expect(rows[0]).toEqual({ status: 'READY_FOR_GENERATION', last_error_code: 'RENDERER_UNAVAILABLE', generation_count: 1 });
      expect(await transition(db, id, 'GENERATING', ID.agentA, 'READY_FOR_GENERATION', { snapshot: { booking: { reference: 'X' } } })).toMatchObject({ ok: true });
      const { rows: count } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.contracts WHERE booking_id = $1`, [booking]);
      expect(count[0].n).toBe(1);
      // L'acteur « système » ne peut pas valider une génération
      expect(
        await transition(db, id, 'GENERATED', null, 'GENERATING', { path: `generated/${ID.agencyA}/${booking}/${id}/contract-2.pdf`, sha: sha('e') })
      ).toMatchObject({ ok: false, code: 'actor_required' });
    });

    it('régénération avant signature : l’empreinte précédente est consignée ; annulation puis remplacement par un nouveau contrat', async () => {
      const booking = await createBooking(db, ID.carA, ID.agencyA);
      const id = (await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.agentA])).contractId as string;
      await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO');
      await transition(db, id, 'GENERATING', ID.agentA, 'READY_FOR_GENERATION', { snapshot: { n: 1 } });
      await transition(db, id, 'GENERATED', ID.agentA, 'GENERATING', { path: `generated/${ID.agencyA}/${booking}/${id}/contract-1.pdf`, sha: sha('1') });
      expect(await transition(db, id, 'READY_FOR_GENERATION', ID.agentA, 'GENERATED')).toMatchObject({ ok: true });
      const { rows } = await db.query<{ metadata: { previousFileSha256?: string } }>(
        `SELECT metadata FROM public.contract_events WHERE contract_id = $1 AND event_type = 'REGENERATION_REQUESTED'`,
        [id]
      );
      expect(rows[0].metadata.previousFileSha256).toBe(sha('1'));

      // Annulation : motif obligatoire, droit d'archivage ; un nouveau contrat peut alors être créé pour la réservation
      expect(await transition(db, id, 'VOIDED', ID.adminA, 'READY_FOR_GENERATION')).toMatchObject({ ok: false, code: 'reason_required' });
      expect(await transition(db, id, 'VOIDED', ID.agentA, 'READY_FOR_GENERATION', { reason: 'Mauvais modèle' })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await transition(db, id, 'VOIDED', ID.adminA, 'READY_FOR_GENERATION', { reason: 'Mauvais modèle' })).toMatchObject({ ok: true });
      const replacement = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.adminA]);
      expect(replacement).toMatchObject({ ok: true, created: true });
      expect(replacement.contractId).not.toBe(id);
      expect(await status(db, id)).toBe('VOIDED');
    });

    it('un nouveau modèle ou une nouvelle version ne modifie jamais un contrat existant', async () => {
      const booking = await createBooking(db, ID.carA, ID.agencyA);
      const created = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.adminA]);
      const before = await db.query(`SELECT template_id, template_version_id, mapping_config_snapshot FROM public.contracts WHERE id = $1`, [created.contractId]);

      const { rows: v2 } = await db.query<{ id: string }>(
        `INSERT INTO public.agency_contract_template_versions
           (template_id, agency_id, version_number, original_file_path, original_file_name, original_file_sha256, original_file_size, file_format, mapping_config)
         VALUES ($1, $2, 2, $3, 'contrat-v2.docx', $4, 999, 'DOCX', '{"nouveau": true}') RETURNING id`,
        [tplCarA.templateId, ID.agencyA, `templates/${ID.agencyA}/${tplCarA.templateId}/v2/original`, sha('f')]
      );
      await call(db, `public.contract_template_version_finalize($1, $2)`, [v2[0].id, ID.adminA]);
      expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [tplCarA.templateId, v2[0].id, ID.adminA])).toMatchObject({ ok: true });

      const after = await db.query(`SELECT template_id, template_version_id, mapping_config_snapshot FROM public.contracts WHERE id = $1`, [created.contractId]);
      expect(after.rows).toEqual(before.rows);
      // Un contrat créé maintenant utilise la nouvelle version
      const next = await createBooking(db, ID.carA, ID.agencyA);
      const nextContract = await call(db, `public.contract_create_for_booking($1, $2)`, [next, ID.adminA]);
      const { rows } = await db.query<{ template_version_id: string }>(`SELECT template_version_id FROM public.contracts WHERE id = $1`, [nextContract.contractId]);
      expect(rows[0].template_version_id).toBe(v2[0].id);
    });
  });

  describe('lecture des contrats et du stockage privé', () => {
    it('chaque agence ne lit que ses contrats et ses événements ; lecteur, révoqué, Super Admin : aucun', async () => {
      const seen = (user: string) =>
        asRole(db, 'authenticated', user, async (tx) =>
          (await tx.query<{ agency_id: string }>(`SELECT DISTINCT agency_id FROM public.contracts`)).rows.map((r) => r.agency_id)
        );
      const bookingB = await createBooking(db, ID.carB, ID.agencyB);
      await call(db, `public.contract_create_for_booking($1, $2)`, [bookingB, ID.adminB]);
      expect(await seen(ID.agentA)).toEqual([ID.agencyA]);
      expect(await seen(ID.adminB)).toEqual([ID.agencyB]);
      expect(await seen(ID.viewerA)).toEqual([]);
      expect(await seen(ID.revokedA)).toEqual([]);
      expect(await seen(ID.superAdmin)).toEqual([]);
      const events = await asRole(db, 'authenticated', ID.adminB, async (tx) =>
        (await tx.query<{ agency_id: string }>(`SELECT DISTINCT agency_id FROM public.contract_events`)).rows.map((r) => r.agency_id)
      );
      expect(events).toEqual([ID.agencyB]);
    });

    it('le bucket est privé ; les objets ne sont lisibles que par les membres autorisés de l’agence du chemin', async () => {
      const { rows: bucket } = await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
        `SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'clickdrive-contracts'`
      );
      expect(bucket[0].public).toBe(false);
      expect(bucket[0].allowed_mime_types).toEqual(['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);

      const paths = [
        `templates/${ID.agencyA}/t/v/original`,
        `generated/${ID.agencyA}/b/c/contract-1.pdf`,
        `signed/${ID.agencyA}/b/c/signed-contract.pdf`,
        `generated/${ID.agencyB}/b/c/contract-1.pdf`,
        `autre/${ID.agencyA}/b/c/x.pdf`,
        `generated/pas-un-uuid/b/c/x.pdf`,
      ];
      for (const name of paths) {
        await db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('clickdrive-contracts', $1)`, [name]);
      }
      const visible = (role: 'authenticated' | 'anon', user: string | null) =>
        asRole(db, role, user, async (tx) =>
          (await tx.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'clickdrive-contracts' ORDER BY name`)).rows.map((r) => r.name)
        );
      expect(await visible('authenticated', ID.agentA)).toEqual(paths.slice(0, 3).sort());
      expect(await visible('authenticated', ID.adminB)).toEqual([`generated/${ID.agencyB}/b/c/contract-1.pdf`]);
      expect(await visible('authenticated', ID.viewerA)).toEqual([]);
      expect(await visible('authenticated', ID.revokedA)).toEqual([]);
      expect(await visible('authenticated', ID.superAdmin)).toEqual([]);
      expect(await visible('anon', null)).toEqual([]);
    });
  });
});

describe('Contrats — dépôt de modèles (20261202000400)', () => {
  let db: PGlite;
  const A = '34000000-0000-4000-8000-00000000000a';
  const B = '34000000-0000-4000-8000-00000000000b';
  const ADMIN_A = '00000000-0000-4000-8000-0000000004a1';
  const AGENT_A = '00000000-0000-4000-8000-0000000004a2';
  const ADMIN_B = '00000000-0000-4000-8000-0000000004b1';
  const uuid = (n: number) => `35000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let seq = 100;

  const path = (agency: string, template: string, version: string) => `templates/${agency}/${template}/${version}/original`;
  const create = (agency: string, actor: string, template: string, version: string, extra: { path?: string; name?: string } = {}) =>
    call(db, `public.contract_template_create($1, $2, $3, $4, $5, 'CAR', 'fr', $6, 'contrat.docx', $7, 2048, 'DOCX', NULL, '{}')`, [
      agency,
      actor,
      template,
      version,
      extra.name ?? 'Contrat standard',
      extra.path ?? path(agency, template, version),
      sha('a'),
    ]);
  const addVersion = (agency: string, actor: string, template: string, version: string) =>
    call(db, `public.contract_template_add_version($1, $2, $3, $4, $5, 'v.docx', $6, 4096, 'DOCX', NULL, 'Mise à jour')`, [
      agency,
      actor,
      template,
      version,
      path(agency, template, version),
      sha('b'),
    ]);
  const ids = () => {
    seq += 2;
    return { template: uuid(seq), version: uuid(seq + 1) };
  };

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    for (const [id, email] of [
      [ADMIN_A, 'admin.a.up@test.invalid'],
      [AGENT_A, 'agent.a.up@test.invalid'],
      [ADMIN_B, 'admin.b.up@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [A, 'Agence A', 'up-a', 'upa@test.invalid']);
    await db.query(agency, [B, 'Agence B', 'up-b', 'upb@test.invalid']);
    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [A, ADMIN_A, 'agency_admin']);
    await db.query(member, [A, AGENT_A, 'agency_agent']);
    await db.query(member, [B, ADMIN_B, 'agency_admin']);
  });

  afterAll(async () => {
    await db?.close();
  });

  it('création : modèle et version 1 en brouillon, audit écrit ; chemin et nom contrôlés', async () => {
    const { template, version } = ids();
    expect(await create(A, ADMIN_A, template, version)).toMatchObject({ ok: true, versionNumber: 1 });
    const { rows } = await db.query<{ status: string; finalized_at: string | null; version_number: number }>(
      `SELECT t.status, v.finalized_at, v.version_number FROM public.agency_contract_templates t
         JOIN public.agency_contract_template_versions v ON v.template_id = t.id WHERE t.id = $1`,
      [template]
    );
    expect(rows[0]).toEqual({ status: 'DRAFT', finalized_at: null, version_number: 1 });
    const { rows: audit } = await db.query<{ action: string }>(`SELECT action FROM public.audit_logs WHERE entity_id = $1`, [template]);
    expect(audit.map((a) => a.action)).toEqual(['CONTRACT_TEMPLATE_CREATED']);

    const other = ids();
    // Chemin d'une autre agence ou d'une autre version : refusé (aucun enregistrement)
    expect(await create(A, ADMIN_A, other.template, other.version, { path: path(B, other.template, other.version) })).toMatchObject({ ok: false, code: 'file_path_invalid' });
    expect(await create(A, ADMIN_A, other.template, other.version, { path: 'templates/autre' })).toMatchObject({ ok: false, code: 'file_path_invalid' });
    expect(await create(A, ADMIN_A, other.template, other.version, { name: ' x ' })).toMatchObject({ ok: false, code: 'name_invalid' });
    const { rows: none } = await db.query(`SELECT 1 FROM public.agency_contract_templates WHERE id = $1`, [other.template]);
    expect(none).toHaveLength(0);
  });

  it('création refusée : sans le droit contracts.manage, ou dans une agence dont on n’est pas membre', async () => {
    const x = ids();
    expect(await create(A, AGENT_A, x.template, x.version)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await create(A, ADMIN_B, x.template, x.version)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await create(A, '00000000-0000-4000-8000-0000000004ff', x.template, x.version)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(
      await errorOf(asRole(db, 'authenticated', ADMIN_A, (tx) => tx.query(`SELECT public.contract_template_archive($1, $2, $3)`, [A, x.template, ADMIN_A])))
    ).toMatch(/permission denied/i);
  });

  it('versions : un seul brouillon à la fois, numérotation continue, jamais dans le modèle d’une autre agence', async () => {
    const { template, version } = ids();
    await create(A, ADMIN_A, template, version);
    const second = ids();
    expect(await addVersion(A, ADMIN_A, template, second.version)).toMatchObject({ ok: false, code: 'draft_exists', versionId: version });
    expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [version, ADMIN_A])).toMatchObject({ ok: true });
    expect(await addVersion(A, ADMIN_A, template, second.version)).toMatchObject({ ok: true, versionNumber: 2 });
    expect(await addVersion(A, AGENT_A, template, ids().version)).toMatchObject({ ok: false, code: 'forbidden' });
    // L'administrateur de B n'atteint pas le modèle de A, même en nommant son propre identifiant d'agence
    expect(await addVersion(B, ADMIN_B, template, ids().version)).toMatchObject({ ok: false, code: 'not_found' });
    // Le modèle de A cité avec l'agence A mais par un acteur de B : refusé
    expect(await addVersion(A, ADMIN_B, template, ids().version)).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('abandon de brouillon : renvoie le fichier à supprimer ; une version finalisée est conservée ; le modèle vide disparaît', async () => {
    const draftOnly = ids();
    await create(A, ADMIN_A, draftOnly.template, draftOnly.version);
    expect(await call(db, `public.contract_template_discard_draft($1, $2, $3)`, [A, draftOnly.version, AGENT_A])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await call(db, `public.contract_template_discard_draft($1, $2, $3)`, [B, draftOnly.version, ADMIN_B])).toMatchObject({ ok: false, code: 'not_found' });
    expect(await call(db, `public.contract_template_discard_draft($1, $2, $3)`, [A, draftOnly.version, ADMIN_A])).toMatchObject({
      ok: true,
      templateRemoved: true,
      filePath: path(A, draftOnly.template, draftOnly.version),
    });
    expect((await db.query(`SELECT 1 FROM public.agency_contract_templates WHERE id = $1`, [draftOnly.template])).rows).toHaveLength(0);

    const kept = ids();
    await create(A, ADMIN_A, kept.template, kept.version);
    await call(db, `public.contract_template_version_finalize($1, $2)`, [kept.version, ADMIN_A]);
    expect(await call(db, `public.contract_template_discard_draft($1, $2, $3)`, [A, kept.version, ADMIN_A])).toMatchObject({ ok: false, code: 'version_finalized' });
    // Brouillon d'une 2e version : abandonné, le modèle et la version 1 restent
    const v2 = ids();
    await addVersion(A, ADMIN_A, kept.template, v2.version);
    expect(await call(db, `public.contract_template_discard_draft($1, $2, $3)`, [A, v2.version, ADMIN_A])).toMatchObject({ ok: true, templateRemoved: false });
    expect((await db.query(`SELECT 1 FROM public.agency_contract_template_versions WHERE template_id = $1`, [kept.template])).rows).toHaveLength(1);
  });

  it('archivage : jamais un modèle actif ; un modèle archivé n’accepte plus de version', async () => {
    const { template, version } = ids();
    await create(A, ADMIN_A, template, version);
    await call(db, `public.contract_template_version_finalize($1, $2)`, [version, ADMIN_A]);
    await call(db, `public.contract_template_set_active($1, $2, $3)`, [template, version, ADMIN_A]);
    expect(await call(db, `public.contract_template_archive($1, $2, $3)`, [A, template, ADMIN_A])).toMatchObject({ ok: false, code: 'template_active' });
    await call(db, `public.contract_template_deactivate($1, $2)`, [template, ADMIN_A]);
    expect(await call(db, `public.contract_template_archive($1, $2, $3)`, [A, template, AGENT_A])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await call(db, `public.contract_template_archive($1, $2, $3)`, [B, template, ADMIN_B])).toMatchObject({ ok: false, code: 'not_found' });
    expect(await call(db, `public.contract_template_archive($1, $2, $3)`, [A, template, ADMIN_A])).toMatchObject({ ok: true });
    expect(await call(db, `public.contract_template_archive($1, $2, $3)`, [A, template, ADMIN_A])).toMatchObject({ ok: false, code: 'already_archived' });
    expect(await addVersion(A, ADMIN_A, template, ids().version)).toMatchObject({ ok: false, code: 'template_archived' });
  });
});

describe('Contrats — configuration d’une version (20261203000100)', () => {
  let db: PGlite;
  const A = '36000000-0000-4000-8000-00000000000a';
  const B = '36000000-0000-4000-8000-00000000000b';
  const ADMIN_A = '00000000-0000-4000-8000-0000000005a1';
  const AGENT_A = '00000000-0000-4000-8000-0000000005a2';
  const ADMIN_B = '00000000-0000-4000-8000-0000000005b1';
  const T = '37000000-0000-4000-8000-000000000001';
  const V = '37000000-0000-4000-8000-000000000002';

  const mappings = [
    { fieldKey: 'locataire', sourcePath: 'customer.full_name', mappingType: 'PLACEHOLDER', required: true, target: { format: 'upper' } },
    { fieldKey: 'customer.cin', sourcePath: 'customer.cin', mappingType: 'PLACEHOLDER', required: false, target: {} },
  ];
  const clauses = [
    { title: 'Carburant', content: 'Rendre le véhicule avec le même niveau de carburant.', position: 0, enabled: true, origin: 'AGENCY_ADDED' },
    { title: 'Assurance', content: 'Texte modifié {{booking.reference}}', position: 1, enabled: true, origin: 'ORIGINAL', contentModified: true, confirmModification: true },
  ];
  const save = (agency: string, version: string, actor: string, m: unknown = mappings, c: unknown = clauses, customization: unknown = { schemaVersion: 1 }) =>
    call(db, `public.contract_version_save_configuration($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)`, [
      agency,
      version,
      actor,
      JSON.stringify(m),
      JSON.stringify(c),
      JSON.stringify(customization),
    ]);

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    for (const [id, email] of [
      [ADMIN_A, 'admin.a.cf@test.invalid'],
      [AGENT_A, 'agent.a.cf@test.invalid'],
      [ADMIN_B, 'admin.b.cf@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [A, 'Agence A', 'cf-a', 'cfa@test.invalid']);
    await db.query(agency, [B, 'Agence B', 'cf-b', 'cfb@test.invalid']);
    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [A, ADMIN_A, 'agency_admin']);
    await db.query(member, [A, AGENT_A, 'agency_agent']);
    await db.query(member, [B, ADMIN_B, 'agency_admin']);
    await call(
      db,
      `public.contract_template_create($1, $2, $3, $4, 'Contrat', 'CAR', 'fr', $5, 'c.docx', $6, 100, 'DOCX', NULL, '{}')`,
      [A, ADMIN_A, T, V, `templates/${A}/${T}/${V}/original`, sha('a')]
    );
  });

  afterAll(async () => {
    await db?.close();
  });

  it('enregistre correspondances, clauses et personnalisation en une transaction, avec audit', async () => {
    expect(await save(A, V, ADMIN_A, mappings, clauses, { schemaVersion: 1, agencyInfo: { name: 'Agence Premium' } })).toMatchObject({ ok: true, mappings: 2, clauses: 2 });
    const { rows: m } = await db.query<{ field_key: string; required: boolean; target_configuration: { format?: string } }>(
      `SELECT field_key, required, target_configuration FROM public.agency_contract_field_mappings WHERE template_version_id = $1 ORDER BY field_key`,
      [V]
    );
    expect(m.map((r) => [r.field_key, r.required, r.target_configuration.format ?? null])).toEqual([
      ['customer.cin', false, null],
      ['locataire', true, 'upper'],
    ]);
    const { rows: c } = await db.query<{ title: string; position: number; content_modified: boolean; modification_confirmed_by: string | null; modification_confirmed_at: string | null }>(
      `SELECT title, position, content_modified, modification_confirmed_by, modification_confirmed_at FROM public.contract_clauses WHERE template_version_id = $1 ORDER BY position`,
      [V]
    );
    expect(c[0]).toMatchObject({ title: 'Carburant', content_modified: false, modification_confirmed_by: null });
    // La confirmation est inscrite par la base : l'acteur et la date ne viennent jamais du navigateur
    expect(c[1]).toMatchObject({ title: 'Assurance', content_modified: true, modification_confirmed_by: ADMIN_A });
    expect(c[1].modification_confirmed_at).not.toBeNull();
    const { rows: v } = await db.query<{ customization_config: { agencyInfo: { name: string } } }>(`SELECT customization_config FROM public.agency_contract_template_versions WHERE id = $1`, [V]);
    expect(v[0].customization_config.agencyInfo.name).toBe('Agence Premium');
    const { rows: audit } = await db.query<{ metadata: { mappings: number; clauses: number } }>(
      `SELECT metadata FROM public.audit_logs WHERE action = 'CONTRACT_VERSION_CONFIGURED' AND entity_id = $1`,
      [V]
    );
    expect(audit[0].metadata).toMatchObject({ mappings: 2, clauses: 2 });
  });

  it('remplace entièrement la configuration précédente', async () => {
    expect(await save(A, V, ADMIN_A, [mappings[0]], [], { schemaVersion: 1 })).toMatchObject({ ok: true, mappings: 1, clauses: 0 });
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.agency_contract_field_mappings WHERE template_version_id = $1`, [V]);
    expect(rows[0].n).toBe(1);
    expect((await db.query(`SELECT 1 FROM public.contract_clauses WHERE template_version_id = $1`, [V])).rows).toHaveLength(0);
  });

  it('modification d’une clause d’origine sans confirmation explicite : refusée, rien n’est modifié', async () => {
    const unconfirmed = [{ title: 'Assurance', content: 'Texte changé', position: 0, origin: 'ORIGINAL', contentModified: true, confirmModification: false }];
    expect(await save(A, V, ADMIN_A, mappings, unconfirmed)).toMatchObject({ ok: false, code: 'modification_not_confirmed', title: 'Assurance' });
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.agency_contract_field_mappings WHERE template_version_id = $1`, [V]);
    expect(rows[0].n).toBe(1);
  });

  it('droits et isolation : agent sans contracts.manage, autre agence, version d’une autre agence', async () => {
    expect(await save(A, V, AGENT_A)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await save(A, V, ADMIN_B)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await save(B, V, ADMIN_B)).toMatchObject({ ok: false, code: 'not_found' });
    expect(await save(A, '37000000-0000-4000-8000-0000000000ff', ADMIN_A)).toMatchObject({ ok: false, code: 'not_found' });
    expect(
      await errorOf(asRole(db, 'authenticated', ADMIN_A, (tx) => tx.query(`SELECT public.contract_version_save_configuration($1, $2, $3, '[]', '[]', '{}')`, [A, V, ADMIN_A])))
    ).toMatch(/permission denied/i);
  });

  it('formes invalides ou trop volumineuses refusées ; clé de champ en double refusée par la base', async () => {
    expect(await call(db, `public.contract_version_save_configuration($1, $2, $3, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb)`, [A, V, ADMIN_A])).toMatchObject({
      ok: false,
      code: 'payload_invalid',
    });
    const many = Array.from({ length: 201 }, (_, i) => ({ fieldKey: `k${i}`, sourcePath: 'customer.cin', mappingType: 'PLACEHOLDER' }));
    expect(await save(A, V, ADMIN_A, many)).toMatchObject({ ok: false, code: 'payload_too_large' });
    expect(await errorOf(save(A, V, ADMIN_A, [mappings[0], mappings[0]]))).toMatch(/duplicate key|unique/i);
    // Le chemin source doit respecter la forme imposée (pas de chemin imbriqué) ; la liste blanche exacte est appliquée par le serveur
    expect(await errorOf(save(A, V, ADMIN_A, [{ fieldKey: 'x', sourcePath: 'customer.cin.length', mappingType: 'PLACEHOLDER' }]))).toMatch(/check constraint/i);
  });

  it('une version finalisée est figée : la configuration ne peut plus être remplacée', async () => {
    await save(A, V, ADMIN_A, mappings, clauses);
    expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [V, ADMIN_A])).toMatchObject({ ok: true });
    expect(await save(A, V, ADMIN_A, [mappings[0]], [])).toMatchObject({ ok: false, code: 'version_finalized' });
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.agency_contract_field_mappings WHERE template_version_id = $1`, [V]);
    expect(rows[0].n).toBe(2);
  });
});

describe('Contrats — aides à la génération (20261204000100)', () => {
  let db: PGlite;
  const A = '38000000-0000-4000-8000-00000000000a';
  const B = '38000000-0000-4000-8000-00000000000b';
  const ADMIN_A = '00000000-0000-4000-8000-0000000006a1';
  const VIEWER_A = '00000000-0000-4000-8000-0000000006a2';
  const ADMIN_B = '00000000-0000-4000-8000-0000000006b1';
  const VEHICLE = '39000000-0000-4000-8000-00000000000a';
  const T = '3a000000-0000-4000-8000-000000000001';
  const V = '3a000000-0000-4000-8000-000000000002';
  let n = 0;

  async function newContract(): Promise<string> {
    n += 1;
    const booking = `3b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await db.query(
      `INSERT INTO public.bookings (id, booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email,
         customer_phone, start_date, end_date, total_days, daily_price, total_price, deposit_amount, status, customer_locale)
       VALUES ($1, $2, $2, $3, $4, 'Client', 'client@test.invalid', '0600000000',
         ('2029-01-01'::date + $5::int), ('2029-01-04'::date + $5::int), 3, 300, 900, 3000, 'APPROVED', 'fr')`,
      [booking, `CD-2029-9${String(n).padStart(5, '0')}`, VEHICLE, A, n * 10]
    );
    const created = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ADMIN_A]);
    expect(created.ok).toBe(true);
    return created.contractId as string;
  }

  const setMissing = (contract: string, actor: string, fields: string[]) =>
    call(db, `public.contract_set_missing_fields($1, $2, $3::text[])`, [contract, actor, fields]);
  const events = async (contract: string, type: string) =>
    (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.contract_events WHERE contract_id = $1 AND event_type = $2`, [contract, type])).rows[0].n;

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    for (const [id, email] of [
      [ADMIN_A, 'admin.a.gen@test.invalid'],
      [VIEWER_A, 'viewer.a.gen@test.invalid'],
      [ADMIN_B, 'admin.b.gen@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [A, 'Agence A', 'gen-a', 'gena@test.invalid']);
    await db.query(agency, [B, 'Agence B', 'gen-b', 'genb@test.invalid']);
    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [A, ADMIN_A, 'agency_admin']);
    await db.query(member, [A, VIEWER_A, 'viewer']);
    await db.query(member, [B, ADMIN_B, 'agency_admin']);
    await db.query(
      `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
       VALUES ($1, $2, 'G-1', 'Dacia', 'Logan', 'gen-car', 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`,
      [VEHICLE, A]
    );
    await call(db, `public.contract_template_create($1, $2, $3, $4, 'Contrat', 'CAR', 'fr', $5, 'c.docx', $6, 100, 'DOCX', NULL, '{}')`, [
      A,
      ADMIN_A,
      T,
      V,
      `templates/${A}/${T}/${V}/original`,
      sha('a'),
    ]);
    await call(db, `public.contract_template_version_finalize($1, $2)`, [V, ADMIN_A]);
    await call(db, `public.contract_template_set_active($1, $2, $3)`, [T, V, ADMIN_A]);
  });

  afterAll(async () => {
    await db?.close();
  });

  it('champs manquants : liste enregistrée, événement seulement si elle change, statut inchangé', async () => {
    const id = await newContract();
    expect(await setMissing(id, ADMIN_A, ['customer.cin', 'customer.passport_number'])).toMatchObject({ ok: true, count: 2 });
    expect(await setMissing(id, ADMIN_A, ['customer.cin', 'customer.passport_number'])).toMatchObject({ ok: true });
    expect(await events(id, 'MISSING_FIELDS_UPDATED')).toBe(1);
    expect(await setMissing(id, ADMIN_A, ['customer.cin'])).toMatchObject({ ok: true, count: 1 });
    expect(await events(id, 'MISSING_FIELDS_UPDATED')).toBe(2);
    const { rows } = await db.query<{ status: string; missing_fields: string[] }>(`SELECT status, missing_fields FROM public.contracts WHERE id = $1`, [id]);
    expect(rows[0]).toEqual({ status: 'PENDING_CUSTOMER_INFO', missing_fields: ['customer.cin'] });
    // L'événement ne contient que des nombres, jamais de donnée du client
    const { rows: meta } = await db.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM public.contract_events WHERE contract_id = $1 AND event_type = 'MISSING_FIELDS_UPDATED'`,
      [id]
    );
    expect(meta.every((row) => Object.keys(row.metadata).join() === 'count')).toBe(true);
  });

  it('champs manquants : droit, isolation, état et forme contrôlés', async () => {
    const id = await newContract();
    expect(await setMissing(id, VIEWER_A, ['customer.cin'])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await setMissing(id, ADMIN_B, ['customer.cin'])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await setMissing('3c000000-0000-4000-8000-0000000000ff', ADMIN_A, [])).toMatchObject({ ok: false, code: 'not_found' });
    expect(await setMissing(id, ADMIN_A, ['pas valide!'])).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await setMissing(id, ADMIN_A, Array.from({ length: 101 }, (_, i) => `k${i}`))).toMatchObject({ ok: false, code: 'payload_too_large' });
    await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO');
    expect(await setMissing(id, ADMIN_A, ['customer.cin'])).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(
      await errorOf(asRole(db, 'authenticated', ADMIN_A, (tx) => tx.query(`SELECT public.contract_set_missing_fields($1, $2, '{}')`, [id, ADMIN_A])))
    ).toMatch(/permission denied/i);
  });

  it('génération bloquée : reprise seulement après le délai, jamais pendant une génération récente', async () => {
    const id = await newContract();
    const reset = () => call(db, `public.contract_reset_stale_generation($1, 10)`, [id]);
    expect(await reset()).toMatchObject({ ok: false, code: 'not_generating' });

    await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO');
    await transition(db, id, 'GENERATING', ADMIN_A, 'READY_FOR_GENERATION', { snapshot: { values: { a: '1' } } });
    expect(await reset()).toMatchObject({ ok: false, code: 'generation_in_progress' });
    expect(await status(db, id)).toBe('GENERATING');

    // Le déclencheur d'horodatage est suspendu le temps de simuler un processus interrompu depuis 30 minutes
    await db.exec(`ALTER TABLE public.contracts DISABLE TRIGGER trg_contracts_touch`);
    await db.query(`UPDATE public.contracts SET updated_at = now() - interval '30 minutes' WHERE id = $1`, [id]);
    await db.exec(`ALTER TABLE public.contracts ENABLE TRIGGER trg_contracts_touch`);

    expect(await reset()).toMatchObject({ ok: true, status: 'READY_FOR_GENERATION' });
    const { rows } = await db.query<{ status: string; last_error_code: string }>(`SELECT status, last_error_code FROM public.contracts WHERE id = $1`, [id]);
    expect(rows[0]).toEqual({ status: 'READY_FOR_GENERATION', last_error_code: 'GENERATION_TIMEOUT' });
    expect(await events(id, 'GENERATION_FAILED')).toBe(1);
    // Une nouvelle génération peut repartir, avec un compteur qui continue (chemin de fichier distinct, jamais d'écrasement)
    await transition(db, id, 'GENERATING', ADMIN_A, 'READY_FOR_GENERATION', { snapshot: { values: { a: '1' } } });
    const { rows: count } = await db.query<{ generation_count: number }>(`SELECT generation_count FROM public.contracts WHERE id = $1`, [id]);
    expect(count[0].generation_count).toBe(2);
    expect(
      await errorOf(asRole(db, 'authenticated', ADMIN_A, (tx) => tx.query(`SELECT public.contract_reset_stale_generation($1)`, [id])))
    ).toMatch(/permission denied/i);
  });
});

describe('Contrats — informations client (20261205000100)', () => {
  let db: PGlite;
  const A = '3d000000-0000-4000-8000-00000000000a';
  const B = '3d000000-0000-4000-8000-00000000000b';
  const ADMIN_A = '00000000-0000-4000-8000-0000000007a1';
  const VIEWER_A = '00000000-0000-4000-8000-0000000007a2';
  const ADMIN_B = '00000000-0000-4000-8000-0000000007b1';
  const VEHICLE = '3e000000-0000-4000-8000-00000000000a';
  const T = '3f000000-0000-4000-8000-000000000001';
  const V = '3f000000-0000-4000-8000-000000000002';
  let n = 0;

  async function newBooking(overrides: { cin?: string | null } = {}): Promise<string> {
    n += 1;
    const booking = `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await db.query(
      `INSERT INTO public.bookings (id, booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email,
         customer_phone, start_date, end_date, total_days, daily_price, total_price, deposit_amount, status, customer_locale, cin)
       VALUES ($1, $2, $2, $3, $4, 'Client', 'client@test.invalid', '0600000000',
         ('2030-01-01'::date + $5::int), ('2030-01-04'::date + $5::int), 3, 300, 900, 3000, 'APPROVED', 'fr', $6)`,
      [booking, `CD-2030-9${String(n).padStart(5, '0')}`, VEHICLE, A, n * 10, overrides.cin ?? null]
    );
    return booking;
  }
  async function newContract(overrides: { cin?: string | null } = {}) {
    const booking = await newBooking(overrides);
    const created = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ADMIN_A]);
    expect(created.ok).toBe(true);
    return { booking, contract: created.contractId as string };
  }

  const submit = (booking: string, details: unknown, fields: unknown = {}, by = 'CUSTOMER', actor: string | null = null) =>
    call(db, `public.contract_submit_customer_info($1, $2::jsonb, $3::jsonb, $4, $5)`, [booking, JSON.stringify(details), JSON.stringify(fields), by, actor]);
  const detailsRow = async (booking: string) =>
    (await db.query<Record<string, unknown>>(`SELECT * FROM public.contract_customer_details WHERE booking_id = $1`, [booking])).rows[0];

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    for (const [id, email] of [
      [ADMIN_A, 'admin.a.ci@test.invalid'],
      [VIEWER_A, 'viewer.a.ci@test.invalid'],
      [ADMIN_B, 'admin.b.ci@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [A, 'Agence A', 'ci-a', 'cia@test.invalid']);
    await db.query(agency, [B, 'Agence B', 'ci-b', 'cib@test.invalid']);
    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [A, ADMIN_A, 'agency_admin']);
    await db.query(member, [A, VIEWER_A, 'viewer']);
    await db.query(member, [B, ADMIN_B, 'agency_admin']);
    await db.query(
      `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
       VALUES ($1, $2, 'C-1', 'Dacia', 'Logan', 'ci-car', 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`,
      [VEHICLE, A]
    );
    await call(db, `public.contract_template_create($1, $2, $3, $4, 'Contrat', 'CAR', 'fr', $5, 'c.docx', $6, 100, 'DOCX', NULL, '{}')`, [
      A,
      ADMIN_A,
      T,
      V,
      `templates/${A}/${T}/${V}/original`,
      sha('a'),
    ]);
    await call(db, `public.contract_template_version_finalize($1, $2)`, [V, ADMIN_A]);
    await call(db, `public.contract_template_set_active($1, $2, $3)`, [T, V, ADMIN_A]);
  });

  afterAll(async () => {
    await db?.close();
  });

  it('saisie du client : informations du contrat enregistrées, champ de la réservation renseigné s’il est vide, traçabilité sans valeur', async () => {
    const { booking, contract } = await newContract({ cin: null });
    const result = await submit(
      booking,
      { passport_number: 'P1234567', customer_address: '5 rue des Orangers, Casablanca', license_issue_date: '2015-06-01', license_category: 'B' },
      { cin: 'AB123456', license_expiry: '2033-01-31' }
    );
    expect(result).toMatchObject({ ok: true, contractId: contract, status: 'PENDING_CUSTOMER_INFO', skipped: [] });

    expect(await detailsRow(booking)).toMatchObject({
      passport_number: 'P1234567',
      customer_address: '5 rue des Orangers, Casablanca',
      license_category: 'B',
      provided_by: 'CUSTOMER',
    });
    const { rows } = await db.query<{ cin: string; license_expiry: string }>(`SELECT cin, license_expiry::text FROM public.bookings WHERE id = $1`, [booking]);
    expect(rows[0]).toEqual({ cin: 'AB123456', license_expiry: '2033-01-31' });

    const { rows: events } = await db.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM public.contract_events WHERE contract_id = $1 AND event_type = 'CUSTOMER_INFO_SUBMITTED'`,
      [contract]
    );
    expect(events[0].metadata).toEqual({ by: 'CUSTOMER', details: 4, booking: 2 });
    const { rows: audit } = await db.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM public.audit_logs WHERE action = 'CONTRACT_CUSTOMER_INFO_SUBMITTED' AND entity_id = $1`,
      [contract]
    );
    expect(JSON.stringify(audit[0].metadata)).not.toMatch(/P1234567|AB123456|Orangers/);
  });

  it('jamais d’écrasement d’une donnée de la réservation ; une nouvelle saisie ne vide pas les champs non fournis', async () => {
    const { booking } = await newContract({ cin: 'ZZ999999' });
    expect(await submit(booking, { passport_number: 'P1234567' }, { cin: 'AB123456' })).toMatchObject({ ok: true, skipped: ['cin'] });
    const { rows } = await db.query<{ cin: string }>(`SELECT cin FROM public.bookings WHERE id = $1`, [booking]);
    expect(rows[0].cin).toBe('ZZ999999');

    // Correction du passeport par le client : mise à jour de ce champ seulement
    await submit(booking, { customer_address: '7 avenue Mohammed V, Nador' });
    await submit(booking, { passport_number: 'P7654321' });
    expect(await detailsRow(booking)).toMatchObject({ passport_number: 'P7654321', customer_address: '7 avenue Mohammed V, Nador' });
    const { rows: count } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.contract_customer_details WHERE booking_id = $1`, [booking]);
    expect(count[0].n).toBe(1);
  });

  it('charges invalides refusées : clé inconnue, forme, vide', async () => {
    const { booking } = await newContract();
    expect(await submit(booking, { role: 'SUPER_ADMIN' })).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await submit(booking, {}, { customer_email: 'x@y.z' })).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await submit(booking, {}, {})).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await submit(booking, [], {})).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await submit(booking, { passport_number: 'P1' }, {}, 'ADMIN')).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await detailsRow(booking)).toBeUndefined();
  });

  it('saisie impossible quand le contrat ne collecte plus : généré, signé, annulé ; réservation inconnue ou sans contrat', async () => {
    const { booking, contract } = await newContract();
    await transition(db, contract, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO');
    expect(await submit(booking, { passport_number: 'P1234567' })).toMatchObject({ ok: true, status: 'READY_FOR_GENERATION' });
    await transition(db, contract, 'GENERATING', ADMIN_A, 'READY_FOR_GENERATION', { snapshot: { values: { a: '1' } } });
    expect(await submit(booking, { passport_number: 'P7777777' })).toMatchObject({ ok: false, code: 'contract_not_collecting', status: 'GENERATING' });
    expect((await detailsRow(booking))?.passport_number).toBe('P1234567');

    const noContract = await newBooking();
    expect(await submit(noContract, { passport_number: 'P1234567' })).toMatchObject({ ok: false, code: 'no_contract' });
    expect(await submit('41000000-0000-4000-8000-0000000000ff', { passport_number: 'P1234567' })).toMatchObject({ ok: false, code: 'not_found' });

    // Un contrat annulé n'est plus « vivant » : rien à compléter
    const voided = await newContract();
    await transition(db, voided.contract, 'VOIDED', ADMIN_A, 'PENDING_CUSTOMER_INFO', { reason: 'Annulé pour test' });
    expect(await submit(voided.booking, { passport_number: 'P1234567' })).toMatchObject({ ok: false, code: 'no_contract' });
  });

  it('saisie par l’agence : droit contracts.generate sur la réservation exigé ; le client ne peut pas se faire passer pour un acteur', async () => {
    const { booking } = await newContract();
    expect(await submit(booking, { passport_number: 'P1234567' }, {}, 'AGENCY', ADMIN_A)).toMatchObject({ ok: true });
    expect((await detailsRow(booking))?.provided_by).toBe('AGENCY');
    expect(await submit(booking, { passport_number: 'P1234567' }, {}, 'AGENCY', VIEWER_A)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await submit(booking, { passport_number: 'P1234567' }, {}, 'AGENCY', ADMIN_B)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await submit(booking, { passport_number: 'P1234567' }, {}, 'AGENCY', null)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await submit(booking, { passport_number: 'P1234567' }, {}, 'CUSTOMER', ADMIN_A)).toMatchObject({ ok: false, code: 'payload_invalid' });
  });

  it('fonctions réservées au serveur ; journal limité à la demande d’informations ; mise à jour système des champs manquants', async () => {
    const { booking, contract } = await newContract();
    const guarded: Array<[string, string]> = [
      [`SELECT public.contract_submit_customer_info($1, '{"passport_number":"P1234567"}', '{}')`, booking],
      [`SELECT public.contract_log_event($1, NULL, 'CUSTOMER_INFO_REQUESTED')`, contract],
    ];
    for (const [sql, id] of guarded) {
      expect(await errorOf(asRole(db, 'authenticated', ADMIN_A, (tx) => tx.query(sql, [id])))).toMatch(/permission denied/i);
      expect(await errorOf(asRole(db, 'anon', null, (tx) => tx.query(sql, [id])))).toMatch(/permission denied/i);
    }
    expect(await call(db, `public.contract_log_event($1, NULL, 'CONTRACT_SIGNED')`, [contract])).toMatchObject({ ok: false, code: 'payload_invalid' });
    expect(await call(db, `public.contract_log_event($1, $2, 'CUSTOMER_INFO_REQUESTED')`, [contract, VIEWER_A])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await call(db, `public.contract_log_event($1, NULL, 'CUSTOMER_INFO_REQUESTED', '{"emailSent":true}')`, [contract])).toMatchObject({ ok: true });
    expect(await call(db, `public.contract_log_event($1, $2, 'CUSTOMER_INFO_REQUESTED')`, [contract, ADMIN_A])).toMatchObject({ ok: true });

    // Réévaluation système après une saisie : acteur NULL accepté, un acteur nommé sans droit refusé
    expect(await call(db, `public.contract_set_missing_fields($1, NULL, ARRAY['customer.cin'])`, [contract])).toMatchObject({ ok: true, count: 1 });
    expect(await call(db, `public.contract_set_missing_fields($1, $2, ARRAY['customer.cin'])`, [contract, VIEWER_A])).toMatchObject({ ok: false, code: 'forbidden' });
  });
});
