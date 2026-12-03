import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { AGENCY_ROLE_CONTRACT_PERMISSIONS, type AccessPermission } from '@clickdrive/shared/roles';
import { asRole, createTestDatabase } from './harness';

/**
 * Phase 8 — matrice de sécurité des contrats : pour CHAQUE acteur (rôles de l'agence, agence étrangère, Super Admin, membre révoqué)
 * et chaque décision (générer, signer, annuler), le résultat en base doit correspondre exactement à la matrice de droits partagée.
 * Aucun acteur sans le droit ne peut changer l'état d'un contrat, et aucun fichier hors du dossier du contrat n'est accepté.
 */

const ID = {
  superAdmin: '00000000-0000-4000-8000-0000000004f1',
  adminA: '00000000-0000-4000-8000-0000000004a1',
  managerA: '00000000-0000-4000-8000-0000000004a2',
  agentA: '00000000-0000-4000-8000-0000000004a3',
  viewerA: '00000000-0000-4000-8000-0000000004a4',
  revokedA: '00000000-0000-4000-8000-0000000004a5',
  adminB: '00000000-0000-4000-8000-0000000004b1',
  agencyA: '40000000-0000-4000-8000-00000000000a',
  agencyB: '40000000-0000-4000-8000-00000000000b',
  carA: '41000000-0000-4000-8000-00000000000a',
  carB: '41000000-0000-4000-8000-00000000000c',
} as const;

type Json = Record<string, unknown> & { ok?: boolean; code?: string };

type Actor = { label: string; id: string; role: keyof typeof AGENCY_ROLE_CONTRACT_PERMISSIONS | null };
const ACTORS: Actor[] = [
  { label: 'administrateur de l’agence', id: ID.adminA, role: 'agency_admin' },
  { label: 'responsable', id: ID.managerA, role: 'agency_manager' },
  { label: 'agent', id: ID.agentA, role: 'agency_agent' },
  { label: 'lecteur', id: ID.viewerA, role: 'viewer' },
  { label: 'membre révoqué', id: ID.revokedA, role: null },
  { label: 'administrateur d’une autre agence', id: ID.adminB, role: null },
  { label: 'Super Admin', id: ID.superAdmin, role: null },
];

const can = (actor: Actor, permission: AccessPermission) =>
  actor.role !== null && (AGENCY_ROLE_CONTRACT_PERMISSIONS[actor.role] as readonly string[]).includes(permission);

let counter = 0;
const sha = (seed: string) => seed.repeat(64).slice(0, 64);

async function call(db: PGlite, sql: string, params: unknown[] = []): Promise<Json> {
  const { rows } = await db.query<{ result: Json }>(`SELECT ${sql} AS result`, params);
  return rows[0].result;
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
    null,
    extra.snapshot ?? null,
    extra.missing ?? null,
  ]);

async function statusOf(db: PGlite, contractId: string): Promise<string> {
  const { rows } = await db.query<{ status: string }>(`SELECT status FROM public.contracts WHERE id = $1`, [contractId]);
  return rows[0].status;
}

describe('Contrats — matrice de sécurité par acteur (phase 8)', () => {
  let db: PGlite;
  let tpl: { templateId: string; versionId: string };

  async function newContract(): Promise<{ id: string; booking: string }> {
    counter += 1;
    const booking = `42000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    const ref = `CD-2027-7${String(counter).padStart(5, '0')}`;
    await db.query(
      `INSERT INTO public.bookings (id, booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email, customer_phone,
         start_date, end_date, total_days, daily_price, total_price, deposit_amount, status, customer_locale)
       VALUES ($1, $2, $2, $3, $4, 'Client', 'client@test.invalid', '0600000000',
         ('2028-02-01'::date + $5::int), ('2028-02-04'::date + $5::int), 3, 300, 900, 3000, 'APPROVED', 'fr')`,
      [booking, ref, ID.carA, ID.agencyA, counter * 10]
    );
    const created = await call(db, `public.contract_create_for_booking($1, $2)`, [booking, ID.adminA]);
    expect(created.ok).toBe(true);
    return { id: created.contractId as string, booking };
  }

  /** Amène un contrat à « prêt pour la signature » avec un acteur autorisé, comme le ferait le serveur */
  async function readyForSignature(): Promise<{ id: string; booking: string }> {
    const { id, booking } = await newContract();
    expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
    expect(await transition(db, id, 'GENERATING', ID.adminA, 'READY_FOR_GENERATION', { snapshot: { customer: { full_name: 'Client' } } })).toMatchObject({ ok: true });
    expect(
      await transition(db, id, 'GENERATED', ID.adminA, 'GENERATING', { path: `generated/${ID.agencyA}/${booking}/${id}/contract-1.pdf`, sha: sha('b'), size: 100 })
    ).toMatchObject({ ok: true });
    expect(await transition(db, id, 'UNDER_REVIEW', ID.adminA, 'GENERATED')).toMatchObject({ ok: true });
    expect(await transition(db, id, 'READY_FOR_SIGNATURE', ID.adminA, 'UNDER_REVIEW')).toMatchObject({ ok: true });
    return { id, booking };
  }

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;

    for (const [id, email] of [
      [ID.superAdmin, 'super.sec@test.invalid'],
      [ID.adminA, 'admin.a.sec@test.invalid'],
      [ID.managerA, 'manager.a.sec@test.invalid'],
      [ID.agentA, 'agent.a.sec@test.invalid'],
      [ID.viewerA, 'viewer.a.sec@test.invalid'],
      [ID.revokedA, 'revoked.a.sec@test.invalid'],
      [ID.adminB, 'admin.b.sec@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    await db.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.superAdmin]);

    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [ID.agencyA, 'Agence A', 'sec-a', 'seca@test.invalid']);
    await db.query(agency, [ID.agencyB, 'Agence B', 'sec-b', 'secb@test.invalid']);

    const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`;
    await db.query(member, [ID.agencyA, ID.adminA, 'agency_admin']);
    await db.query(member, [ID.agencyA, ID.managerA, 'agency_manager']);
    await db.query(member, [ID.agencyA, ID.agentA, 'agency_agent']);
    await db.query(member, [ID.agencyA, ID.viewerA, 'viewer']);
    await db.query(member, [ID.agencyB, ID.adminB, 'agency_admin']);
    await db.query(`INSERT INTO public.agency_members (agency_id, user_id, role, status, revoked_at) VALUES ($1, $2, 'agency_admin', 'REVOKED', now())`, [ID.agencyA, ID.revokedA]);

    const car = `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
                 VALUES ($1, $2, $3, 'Dacia', 'Logan', $4, 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`;
    await db.query(car, [ID.carA, ID.agencyA, 'SEC-A1', 'sec-car-a']);
    await db.query(car, [ID.carB, ID.agencyB, 'SEC-B1', 'sec-car-b']);

    const { rows: t } = await db.query<{ id: string }>(
      `INSERT INTO public.agency_contract_templates (agency_id, name, vehicle_type, language, created_by) VALUES ($1, 'Contrat sécurité', 'CAR', 'fr', $2) RETURNING id`,
      [ID.agencyA, ID.adminA]
    );
    const { rows: v } = await db.query<{ id: string }>(
      `INSERT INTO public.agency_contract_template_versions (template_id, agency_id, version_number, original_file_path, original_file_name, original_file_sha256, original_file_size, file_format, created_by)
       VALUES ($1, $2, 1, $3, 'contrat.docx', $4, 12345, 'DOCX', $5) RETURNING id`,
      [t[0].id, ID.agencyA, `templates/${ID.agencyA}/${t[0].id}/v1/original`, sha('a'), ID.adminA]
    );
    expect(await call(db, `public.contract_template_version_finalize($1, $2)`, [v[0].id, ID.adminA])).toMatchObject({ ok: true });
    expect(await call(db, `public.contract_template_set_active($1, $2, $3)`, [t[0].id, v[0].id, ID.adminA])).toMatchObject({ ok: true });
    tpl = { templateId: t[0].id, versionId: v[0].id };
  });

  afterAll(async () => {
    await db?.close();
  });

  it('génération (contracts.generate) : seuls les rôles autorisés de l’agence du contrat, jamais un autre', async () => {
    for (const actor of ACTORS) {
      const { id } = await newContract();
      const result = await transition(db, id, 'READY_FOR_GENERATION', actor.id, 'PENDING_CUSTOMER_INFO', { missing: [] });
      if (can(actor, 'contracts.generate')) {
        expect(result, actor.label).toMatchObject({ ok: true });
        expect(await statusOf(db, id)).toBe('READY_FOR_GENERATION');
      } else {
        expect(result, actor.label).toMatchObject({ ok: false, code: 'forbidden' });
        expect(await statusOf(db, id), actor.label).toBe('PENDING_CUSTOMER_INFO');
      }
    }
  });

  it('signature (contracts.sign) : seuls les rôles autorisés ; l’échec ne laisse ni fichier ni signature', async () => {
    for (const actor of ACTORS) {
      const { id, booking } = await readyForSignature();
      const path = `signed/${ID.agencyA}/${booking}/${id}/signed-contract.pdf`;
      const result = await transition(db, id, 'SIGNED', actor.id, 'READY_FOR_SIGNATURE', { path, sha: sha('c'), size: 200 });
      const { rows } = await db.query<{ status: string; signed_file_path: string | null; signed_at: string | null }>(
        `SELECT status, signed_file_path, signed_at FROM public.contracts WHERE id = $1`,
        [id]
      );
      if (can(actor, 'contracts.sign')) {
        expect(result, actor.label).toMatchObject({ ok: true });
        expect(rows[0].status).toBe('SIGNED');
        expect(rows[0].signed_file_path).toBe(path);
      } else {
        expect(result, actor.label).toMatchObject({ ok: false, code: 'forbidden' });
        expect(rows[0], actor.label).toMatchObject({ status: 'READY_FOR_SIGNATURE', signed_file_path: null, signed_at: null });
      }
    }
  });

  it('annulation (contracts.archive) : motif obligatoire, droit exigé, contrat inchangé en cas de refus', async () => {
    for (const actor of ACTORS) {
      const { id } = await newContract();
      const result = await transition(db, id, 'VOIDED', actor.id, 'PENDING_CUSTOMER_INFO', { reason: 'Erreur de saisie' });
      if (can(actor, 'contracts.archive')) {
        expect(result, actor.label).toMatchObject({ ok: true });
        expect(await statusOf(db, id)).toBe('VOIDED');
      } else {
        expect(result, actor.label).toMatchObject({ ok: false, code: 'forbidden' });
        expect(await statusOf(db, id), actor.label).toBe('PENDING_CUSTOMER_INFO');
      }
    }
    const { id } = await newContract();
    expect(await transition(db, id, 'VOIDED', ID.adminA, 'PENDING_CUSTOMER_INFO')).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await transition(db, id, 'VOIDED', ID.adminA, 'PENDING_CUSTOMER_INFO', { reason: 'ab' })).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await statusOf(db, id)).toBe('PENDING_CUSTOMER_INFO');
  });

  it('seul le système (acteur nul) peut passer les transitions automatiques ; les autres décisions exigent un utilisateur', async () => {
    const { id } = await newContract();
    expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
    expect(await transition(db, id, 'GENERATING', null, 'READY_FOR_GENERATION', { snapshot: { a: 1 } })).toMatchObject({ ok: false });
    expect(await statusOf(db, id)).toBe('READY_FOR_GENERATION');
    const signable = await readyForSignature();
    expect(
      await transition(db, signable.id, 'SIGNED', null, 'READY_FOR_SIGNATURE', { path: `signed/${ID.agencyA}/${signable.booking}/${signable.id}/signed-contract.pdf`, sha: sha('c') })
    ).toMatchObject({ ok: false });
    expect(await transition(db, signable.id, 'VOIDED', null, 'READY_FOR_SIGNATURE', { reason: 'Test système' })).toMatchObject({ ok: false });
    expect(await statusOf(db, signable.id)).toBe('READY_FOR_SIGNATURE');
  });

  it('un fichier signé hors du dossier du contrat (autre agence, autre contrat, autre dossier) est refusé', async () => {
    const a = await readyForSignature();
    const other = await readyForSignature();
    const wrong = [
      `signed/${ID.agencyB}/${a.booking}/${a.id}/signed-contract.pdf`,
      `signed/${ID.agencyA}/${other.booking}/${other.id}/signed-contract.pdf`,
      `generated/${ID.agencyA}/${a.booking}/${a.id}/signed-contract.pdf`,
      `../signed/${ID.agencyA}/${a.booking}/${a.id}/x.pdf`,
    ];
    for (const path of wrong) {
      expect(await transition(db, a.id, 'SIGNED', ID.adminA, 'READY_FOR_SIGNATURE', { path, sha: sha('c') }), path).toMatchObject({ ok: false, code: 'file_invalid' });
    }
    // Chemins qui commencent par le bon dossier mais en sortent (« .. »), ou aux caractères inattendus : refusés par la contrainte de la table
    for (const path of [
      `signed/${ID.agencyA}/${a.booking}/${a.id}/../../${other.id}/x.pdf`,
      `signed/${ID.agencyA}/${a.booking}/${a.id}/..\\x.pdf`,
      `signed/${ID.agencyA}/${a.booking}/${a.id}//x.pdf`,
      `signed/${ID.agencyA}/${a.booking}/${a.id}/x y.pdf`,
    ]) {
      const refused = await transition(db, a.id, 'SIGNED', ID.adminA, 'READY_FOR_SIGNATURE', { path, sha: sha('c') }).then(
        (result) => result.ok === false,
        () => true
      );
      expect(refused, path).toBe(true);
    }
    expect(await transition(db, a.id, 'SIGNED', ID.adminA, 'READY_FOR_SIGNATURE', { path: `signed/${ID.agencyA}/${a.booking}/${a.id}/signed-contract.pdf`, sha: 'xyz' })).toMatchObject({
      ok: false,
      code: 'file_invalid',
    });
    expect(await statusOf(db, a.id)).toBe('READY_FOR_SIGNATURE');
  });

  it('double signature ou état périmé : la seconde demande échoue et le premier fichier signé est conservé', async () => {
    const { id, booking } = await readyForSignature();
    const first = `signed/${ID.agencyA}/${booking}/${id}/signed-contract.pdf`;
    expect(await transition(db, id, 'SIGNED', ID.adminA, 'READY_FOR_SIGNATURE', { path: first, sha: sha('c') })).toMatchObject({ ok: true });
    expect(await transition(db, id, 'SIGNED', ID.adminA, 'READY_FOR_SIGNATURE', { path: first, sha: sha('d') })).toMatchObject({ ok: false });
    expect(await transition(db, id, 'SIGNED', ID.adminA, 'SIGNED', { path: `signed/${ID.agencyA}/${booking}/${id}/autre.pdf`, sha: sha('d') })).toMatchObject({ ok: false });
    const { rows } = await db.query<{ signed_file_path: string; signed_file_sha256: string }>(`SELECT signed_file_path, signed_file_sha256 FROM public.contracts WHERE id = $1`, [id]);
    expect(rows[0]).toEqual({ signed_file_path: first, signed_file_sha256: sha('c') });
  });

  it('un contrat annulé ne peut plus être signé ni archivé ; l’annulation ne supprime ni fichier ni événement', async () => {
    const { id, booking } = await readyForSignature();
    expect(await transition(db, id, 'VOIDED', ID.adminA, 'READY_FOR_SIGNATURE', { reason: 'Mauvais modèle' })).toMatchObject({ ok: true });
    expect(
      await transition(db, id, 'SIGNED', ID.adminA, 'VOIDED', { path: `signed/${ID.agencyA}/${booking}/${id}/signed-contract.pdf`, sha: sha('c') })
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    expect(await transition(db, id, 'ARCHIVED', ID.adminA, 'VOIDED')).toMatchObject({ ok: false });
    const { rows } = await db.query<{ generated_file_path: string | null; n: number }>(
      `SELECT c.generated_file_path, (SELECT count(*)::int FROM public.contract_events e WHERE e.contract_id = c.id) AS n FROM public.contracts c WHERE c.id = $1`,
      [id]
    );
    expect(rows[0].generated_file_path).toContain(`generated/${ID.agencyA}/`);
    expect(rows[0].n).toBeGreaterThanOrEqual(6);
    expect(tpl.templateId).toBeTruthy();
  });

  describe('début de génération : jeton lu dans le même appel', () => {
    it('renvoie le numéro de génération ; une seconde demande est refusée ; il croît à chaque nouvelle génération', async () => {
      const { id } = await newContract();
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
      expect(await call(db, `public.contract_begin_generation($1, $2, $3)`, [id, ID.adminA, JSON.stringify({ values: { a: '1' } })])).toMatchObject({ ok: true, generation: 1 });
      expect(await call(db, `public.contract_begin_generation($1, $2, $3)`, [id, ID.adminA, JSON.stringify({ values: { a: '1' } })])).toMatchObject({ ok: false, code: 'transition_conflict' });
      expect(await call(db, `public.contract_abort_generation($1, 1, 'TEST')`, [id])).toMatchObject({ ok: true });
      expect(await call(db, `public.contract_begin_generation($1, $2, $3)`, [id, ID.adminA, JSON.stringify({ values: { a: '2' } })])).toMatchObject({ ok: true, generation: 2 });
    });
  });

  describe('génération : jeton de verrouillage (fencing)', () => {
    const complete = (id: string, generation: number, path: string) =>
      call(db, `public.contract_complete_generation($1, $2, $3, $4, $5, $6)`, [id, generation, ID.adminA, path, sha('e'), 100]);
    const abort = (id: string, generation: number) => call(db, `public.contract_abort_generation($1, $2, 'TEST')`, [id, generation]);

    /** Génération 1 libérée après un délai, puis génération 2 démarrée : la première, en retard, ne doit plus rien pouvoir faire */
    async function replacedGeneration() {
      const { id, booking } = await newContract();
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
      expect(await transition(db, id, 'GENERATING', ID.adminA, 'READY_FOR_GENERATION', { snapshot: { values: { a: '1' } } })).toMatchObject({ ok: true });
      // Le déclencheur d'horodatage réécrirait la date : on le suspend le temps de simuler une génération restée bloquée
      await db.exec(`ALTER TABLE public.contracts DISABLE TRIGGER trg_contracts_touch`);
      await db.query(`UPDATE public.contracts SET updated_at = now() - interval '1 hour' WHERE id = $1`, [id]);
      await db.exec(`ALTER TABLE public.contracts ENABLE TRIGGER trg_contracts_touch`);
      expect(await call(db, `public.contract_reset_stale_generation($1, 10)`, [id])).toMatchObject({ ok: true });
      expect(await transition(db, id, 'GENERATING', ID.adminA, 'READY_FOR_GENERATION', { snapshot: { values: { a: '2' } } })).toMatchObject({ ok: true });
      const path = (n: number) => `generated/${ID.agencyA}/${booking}/${id}/contract-${n}.pdf`;
      return { id, path };
    }

    it('une génération remplacée ne peut ni terminer ni abandonner : la génération courante reste intacte', async () => {
      const { id, path } = await replacedGeneration();
      expect(await complete(id, 1, path(1))).toMatchObject({ ok: false, code: 'stale_generation' });
      expect(await abort(id, 1)).toMatchObject({ ok: false, code: 'stale_generation' });
      expect(await statusOf(db, id)).toBe('GENERATING');
      const { rows } = await db.query<{ generated_file_path: string | null }>(`SELECT generated_file_path FROM public.contracts WHERE id = $1`, [id]);
      expect(rows[0].generated_file_path).toBeNull();
    });

    it('la génération courante termine avec un fichier de SON numéro, une seule fois', async () => {
      const { id, path } = await replacedGeneration();
      expect(await complete(id, 2, path(1))).toMatchObject({ ok: false, code: 'file_invalid' });
      expect(await complete(id, 2, path(2).replace('.pdf', '.exe'))).toMatchObject({ ok: false, code: 'file_invalid' });
      expect(await complete(id, 2, path(2))).toMatchObject({ ok: true });
      expect(await statusOf(db, id)).toBe('GENERATED');
      const { rows } = await db.query<{ generated_file_path: string }>(`SELECT generated_file_path FROM public.contracts WHERE id = $1`, [id]);
      expect(rows[0].generated_file_path).toBe(path(2));
      expect(await complete(id, 2, path(2))).toMatchObject({ ok: false, code: 'transition_conflict' });
    });

    it('la génération courante peut abandonner : retour à « prêt » avec le code d’erreur', async () => {
      const { id } = await replacedGeneration();
      expect(await abort(id, 2)).toMatchObject({ ok: true });
      expect(await statusOf(db, id)).toBe('READY_FOR_GENERATION');
      const { rows } = await db.query<{ last_error_code: string }>(`SELECT last_error_code FROM public.contracts WHERE id = $1`, [id]);
      expect(rows[0].last_error_code).toBe('TEST');
    });
  });

  describe('données personnelles et fonctions réservées au serveur', () => {
    it('aucune session (membre, Super Admin, anonyme) ne lit l’instantané des données client', async () => {
      await readyForSignature();
      for (const [role, user] of [
        ['authenticated', ID.adminA],
        ['authenticated', ID.superAdmin],
        ['anon', null],
      ] as const) {
        await expect(asRole(db, role, user, (tx) => tx.query(`SELECT contract_data_snapshot FROM public.contracts`))).rejects.toThrow(/permission denied/i);
      }
      // Les colonnes autorisées restent lisibles par un membre de l'agence
      const rows = await asRole(db, 'authenticated', ID.adminA, async (tx) => (await tx.query(`SELECT id, status FROM public.contracts`)).rows);
      expect(rows.length).toBeGreaterThan(0);
    });

    it('fonctions de fin, d’abandon et de réconciliation : service_role seulement', async () => {
      const signatures = [
        'public.contract_complete_generation(uuid,integer,uuid,text,text,integer)',
        'public.contract_abort_generation(uuid,integer,text)',
        'public.contract_storage_reconciliation(integer,integer)',
      ];
      for (const signature of signatures) {
        const { rows } = await db.query<{ svc: boolean; auth: boolean; anon: boolean }>(
          `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS svc,
                  has_function_privilege('authenticated', $1, 'EXECUTE') AS auth,
                  has_function_privilege('anon', $1, 'EXECUTE') AS anon`,
          [signature]
        );
        expect(rows[0], signature).toEqual({ svc: true, auth: false, anon: false });
      }
    });
  });

  describe('réconciliation Storage / PostgreSQL', () => {
    type Report = {
      unreferencedGenerated: string[];
      unreferencedSigned: string[];
      unreferencedTemplates: string[];
      missingObjects: Array<{ kind: string; id: string; path: string }>;
    };
    const putObject = (name: string, ageMinutes: number) =>
      db.query(`INSERT INTO storage.objects (bucket_id, name, created_at) VALUES ('clickdrive-contracts', $1, now() - make_interval(mins => $2::int))`, [name, ageMinutes]);

    it('fichiers orphelins et lignes sans fichier : détectés ; fichiers référencés, récents ou en cours de génération : jamais proposés', async () => {
      const kept = await readyForSignature();
      const lost = await readyForSignature();
      const inProgress = await newContract();
      expect(await transition(db, inProgress.id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
      expect(await transition(db, inProgress.id, 'GENERATING', ID.adminA, 'READY_FOR_GENERATION', { snapshot: { values: { a: '1' } } })).toMatchObject({ ok: true });

      const gen = (c: { id: string; booking: string }, n: number) => `generated/${ID.agencyA}/${c.booking}/${c.id}/contract-${n}.pdf`;
      const THREE_DAYS = 3 * 24 * 60;
      await putObject(gen(kept, 1), THREE_DAYS); // référencé
      await putObject(gen(kept, 7), THREE_DAYS); // orphelin ancien
      await putObject(gen(kept, 8), 10); // orphelin récent : peut être en cours de dépôt
      await putObject(gen(inProgress, 1), THREE_DAYS); // le contrat est en cours de génération
      const signedOrphan = `signed/${ID.agencyA}/${kept.booking}/${kept.id}/signed-contract.pdf`;
      const templateOrphan = `templates/${ID.agencyA}/orphelin/v1/original`;
      await putObject(signedOrphan, THREE_DAYS);
      await putObject(templateOrphan, THREE_DAYS);

      const { rows } = await db.query<{ report: Report }>(`SELECT public.contract_storage_reconciliation(1440, 500) AS report`);
      const report = rows[0].report;

      expect(report.unreferencedGenerated).toEqual([gen(kept, 7)]);
      expect(report.unreferencedSigned).toEqual([signedOrphan]);
      expect(report.unreferencedTemplates).toContain(templateOrphan);
      // Un contrat qui référence un fichier absent est signalé ; celui dont le fichier existe ne l'est pas
      expect(report.missingObjects).toContainEqual({ kind: 'generated', id: lost.id, path: gen(lost, 1) });
      expect(report.missingObjects.some((entry) => entry.id === kept.id && entry.kind === 'generated')).toBe(false);
    });

    it('délai et limite invalides : refusés', async () => {
      await expect(db.query(`SELECT public.contract_storage_reconciliation(1, 10)`)).rejects.toThrow(/CONTRACT_RECONCILE_AGE_INVALID/);
      await expect(db.query(`SELECT public.contract_storage_reconciliation(60, 0)`)).rejects.toThrow(/CONTRACT_RECONCILE_LIMIT_INVALID/);
    });
  });

  describe('file de génération asynchrone : idempotence, bail, reprises, historique', () => {
    const enqueue = (id: string, regenerate = false, key: string | null = null, actor: string = ID.adminA) =>
      call(db, `public.contract_job_enqueue($1, $2, $3, $4, $5)`, [id, ID.agencyA, actor, regenerate, key]);
    const finish = (jobId: string, outcome: string, code: string | null = null) =>
      call(db, `public.contract_job_finish($1, $2, $3, 60)`, [jobId, outcome, code]);
    async function claimAll(): Promise<Array<{ jobId: string; contractId: string; attempt: number }>> {
      const { rows } = await db.query<{ jobs: Array<{ jobId: string; contractId: string; attempt: number }> }>(`SELECT public.contract_job_claim(20, 120) AS jobs`);
      return rows[0].jobs;
    }
    async function readyContract() {
      const { id } = await newContract();
      expect(await transition(db, id, 'READY_FOR_GENERATION', null, 'PENDING_CUSTOMER_INFO', { missing: [] })).toMatchObject({ ok: true });
      return id;
    }
    const makeDue = (jobId: string) => db.query(`UPDATE public.contract_generation_jobs SET run_after = now() - interval '1 second' WHERE id = $1`, [jobId]);

    it('une demande identique ou concurrente renvoie la même demande (une seule active par contrat)', async () => {
      const id = await readyContract();
      const first = await enqueue(id, false, 'cle-idempotence-1');
      expect(first).toMatchObject({ ok: true, duplicate: false, status: 'QUEUED' });
      expect(await enqueue(id, false, 'cle-idempotence-1')).toMatchObject({ jobId: first.jobId, duplicate: true });
      expect(await enqueue(id, false, 'autre-cle-0002')).toMatchObject({ jobId: first.jobId, duplicate: true });
      const { rows } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM public.contract_generation_jobs WHERE contract_id = $1`, [id]);
      expect(Number(rows[0].n)).toBe(1);
    });

    it('contrat inconnu, autre agence ou état inadapté : refusé ; déjà généré sans régénération : rien en file', async () => {
      expect(await call(db, `public.contract_job_enqueue($1, $2, $3)`, [ID.agencyB, ID.agencyA, ID.adminA])).toMatchObject({ ok: false, code: 'not_found' });
      const pending = (await newContract()).id;
      expect(await enqueue(pending)).toMatchObject({ ok: false, code: 'transition_conflict' });
      const { id } = await readyForSignature();
      expect(await enqueue(id)).toMatchObject({ ok: true, jobId: null, alreadyGenerated: true });
      expect(await enqueue(id, true)).toMatchObject({ ok: true, duplicate: false });
    });

    it('réservation exclusive, succès, historique détaillé sans donnée d’identité', async () => {
      const id = await readyContract();
      const queued = await enqueue(id);
      const claimed = (await claimAll()).filter((job) => job.contractId === id);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]).toMatchObject({ jobId: queued.jobId, attempt: 1 });
      // Deuxième travailleur : plus rien à prendre pour ce contrat
      expect((await claimAll()).some((job) => job.contractId === id)).toBe(false);
      expect(await finish(queued.jobId as string, 'SUCCEEDED')).toMatchObject({ ok: true, status: 'SUCCEEDED' });
      // Fin rejouée : sans effet
      expect(await finish(queued.jobId as string, 'SUCCEEDED')).toMatchObject({ ok: false, code: 'job_not_running' });
      const { rows } = await db.query<{ event_type: string; metadata: Record<string, unknown> }>(
        `SELECT event_type, metadata FROM public.contract_events WHERE contract_id = $1 AND event_type LIKE 'GENERATION_%' ORDER BY created_at, id`, [id]);
      expect(rows.map((row) => row.event_type)).toEqual(['GENERATION_QUEUED', 'GENERATION_STARTED', 'GENERATION_SUCCEEDED']);
      expect(rows[2].metadata).toMatchObject({ jobId: queued.jobId, attempt: 1 });
      expect(rows[2].metadata).toHaveProperty('durationMs');
    });

    it('reprise avec délai, puis abandon (DEAD) au-delà du nombre de tentatives', async () => {
      const id = await readyContract();
      const queued = await enqueue(id);
      await db.query(`UPDATE public.contract_generation_jobs SET max_attempts = 2 WHERE id = $1`, [queued.jobId]);
      await claimAll();
      expect(await finish(queued.jobId as string, 'RETRY', 'RENDERER_UNAVAILABLE')).toMatchObject({ status: 'QUEUED', attempt: 1 });
      // Pas encore échue : non réservée
      expect((await claimAll()).some((job) => job.contractId === id)).toBe(false);
      await makeDue(queued.jobId as string);
      expect((await claimAll()).filter((job) => job.contractId === id)[0]).toMatchObject({ attempt: 2 });
      expect(await finish(queued.jobId as string, 'RETRY', 'RENDERER_UNAVAILABLE')).toMatchObject({ status: 'DEAD' });
      const { rows } = await db.query<{ event_type: string }>(`SELECT event_type FROM public.contract_events WHERE contract_id = $1 AND event_type LIKE 'GENERATION_%' ORDER BY created_at, id`, [id]);
      expect(rows.map((row) => row.event_type)).toContain('GENERATION_RETRY_SCHEDULED');
      expect(rows.map((row) => row.event_type)).toContain('GENERATION_ABANDONED');
      // Le contrat peut être redemandé une fois la demande morte
      expect(await enqueue(id)).toMatchObject({ ok: true, duplicate: false });
    });

    it('échec définitif : FAILED ; bail expiré : la demande repart en file', async () => {
      const failing = await readyContract();
      const job = await enqueue(failing);
      await claimAll();
      expect(await finish(job.jobId as string, 'FAILED', 'FILL_ISSUES')).toMatchObject({ status: 'FAILED' });

      const stuck = await readyContract();
      const stuckJob = await enqueue(stuck);
      await claimAll();
      await db.query(`UPDATE public.contract_generation_jobs SET locked_until = now() - interval '1 minute' WHERE id = $1`, [stuckJob.jobId]);
      await claimAll();
      const { rows } = await db.query<{ status: string; last_error_code: string | null; attempts: number }>(
        `SELECT status, last_error_code, attempts FROM public.contract_generation_jobs WHERE id = $1`, [stuckJob.jobId]);
      expect(rows[0]).toMatchObject({ status: 'QUEUED', last_error_code: 'LEASE_EXPIRED', attempts: 1 });
    });

    it('paramètres invalides refusés ; métriques cohérentes', async () => {
      await expect(db.query(`SELECT public.contract_job_claim(0, 120)`)).rejects.toThrow(/CONTRACT_JOB_CLAIM_INVALID/);
      await expect(db.query(`SELECT public.contract_job_finish(gen_random_uuid(), 'AUTRE', NULL, 60)`)).rejects.toThrow(/CONTRACT_JOB_OUTCOME_INVALID/);
      const metrics = await call(db, `public.contract_reliability_metrics()`);
      for (const key of ['queued', 'running', 'retrying', 'dead', 'failed24h', 'succeeded24h', 'oldestQueuedSeconds', 'stuckGenerating', 'p95DurationMs']) {
        expect(typeof metrics[key]).toBe('number');
      }
      expect(Number(metrics.dead)).toBeGreaterThanOrEqual(1);
      expect(Number(metrics.succeeded24h)).toBeGreaterThanOrEqual(1);
    });

    it('privilèges : réservé au serveur ; les membres lisent les demandes de leur agence seulement', async () => {
      for (const sql of [
        `public.contract_job_enqueue(gen_random_uuid(), gen_random_uuid(), NULL)`,
        `public.contract_job_claim(1, 60)`,
        `public.contract_reliability_metrics()`,
      ]) {
        await expect(asRole(db, 'authenticated', ID.adminA, (tx) => tx.query(`SELECT ${sql}`))).rejects.toThrow(/permission denied/i);
      }
      const count = (user: string) => asRole(db, 'authenticated', user, async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.contract_generation_jobs`)).rows[0].n);
      expect(await count(ID.adminA)).toBeGreaterThan(0);
      expect(await count(ID.adminB)).toBe(0);
    });
  });
});
