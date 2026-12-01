import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase, errorOf } from './harness';

/**
 * Migration 20261201000100 : cycle de vie des abonnements, registre des paiements, gestion administrateur.
 * Les fonctions sont exécutées en base réelle (PGlite) ; les dates sont relatives à aujourd'hui.
 */

const ID = {
  admin: '00000000-0000-4000-8000-0000000002f1',
  member: '00000000-0000-4000-8000-0000000002a1',
  otherMember: '00000000-0000-4000-8000-0000000002b1',
  agencyLate: '20000000-0000-4000-8000-00000000000a',
  agencyGrace: '20000000-0000-4000-8000-00000000000b',
  agencyTrial: '20000000-0000-4000-8000-00000000000c',
  agencyNoRenew: '20000000-0000-4000-8000-00000000000d',
  agencyOk: '20000000-0000-4000-8000-00000000000e',
  agencyManage: '20000000-0000-4000-8000-00000000000f',
  agencyFleet: '20000000-0000-4000-8000-000000000010',
  agencyRequest: '20000000-0000-4000-8000-000000000011',
} as const;

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[] = []): Promise<Json> {
  const { rows } = await db.query<{ result: Json }>(`SELECT ${sql} AS result`, params);
  return rows[0].result;
}

const manage = (db: PGlite, agency: string, action: string, extra: Record<string, unknown> = {}) =>
  call(
    db,
    `public.admin_manage_subscription($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      agency,
      action,
      ID.admin,
      extra.reason ?? null,
      extra.plan ?? null,
      extra.months ?? 1,
      extra.amount ?? null,
      extra.reference ?? null,
      extra.days ?? null,
      extra.limit ?? null,
      extra.autoRenew ?? null,
    ]
  );

async function subscription(db: PGlite, agency: string) {
  const { rows } = await db.query<{ status: string; end: string; auto_renew: boolean; limit: number | null; slug: string }>(
    `SELECT s.status, s.billing_cycle_end::text AS end, s.auto_renew, s.custom_vehicle_limit AS limit, p.slug
       FROM public.agency_subscriptions s JOIN public.subscription_plans p ON p.id = s.plan_id WHERE s.agency_id = $1`,
    [agency]
  );
  return rows[0];
}

/** Date relative à aujourd'hui, au format AAAA-MM-JJ */
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('Cycle de vie des abonnements et registre des paiements', () => {
  let db: PGlite;

  async function addSubscription(
    agency: string,
    plan: string,
    status: string,
    cycleEnd: number,
    options: { autoRenew?: boolean } = {}
  ) {
    await db.query(
      `INSERT INTO public.agency_subscriptions (agency_id, plan_id, status, price_paid, billing_cycle_start, billing_cycle_end, auto_renew)
       SELECT $1, id, $2, price_monthly, $3::date, $4::date, $5 FROM public.subscription_plans WHERE slug = $6`,
      [agency, status, day(cycleEnd - 30), day(cycleEnd), options.autoRenew ?? true, plan]
    );
  }

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;

    for (const [id, email] of [
      [ID.admin, 'admin.cycle@test.invalid'],
      [ID.member, 'member.cycle@test.invalid'],
      [ID.otherMember, 'other.cycle@test.invalid'],
    ]) {
      await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
    }
    await db.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.admin]);

    const agencies: [string, string][] = [
      [ID.agencyLate, 'Agence en retard'],
      [ID.agencyGrace, 'Agence hors grâce'],
      [ID.agencyTrial, 'Agence en essai'],
      [ID.agencyNoRenew, 'Agence sans renouvellement'],
      [ID.agencyOk, 'Agence à jour'],
      [ID.agencyManage, 'Agence gérée'],
      [ID.agencyFleet, 'Agence grande flotte'],
      [ID.agencyRequest, 'Agence demande'],
    ];
    for (const [id, name] of agencies) {
      await db.query(
        `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
         VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`,
        [id, name, `cycle-${id.slice(-3)}`, `agence-${id.slice(-3)}@test.invalid`]
      );
    }
    await db.query(`INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, 'agency_admin', 'ACTIVE')`, [
      ID.agencyLate,
      ID.member,
    ]);
    await db.query(`INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, 'agency_admin', 'ACTIVE')`, [
      ID.agencyOk,
      ID.otherMember,
    ]);

    await addSubscription(ID.agencyLate, 'starter', 'ACTIVE', -1); // échue hier : retard
    await addSubscription(ID.agencyGrace, 'starter', 'PAST_DUE', -10); // grâce de 7 jours écoulée : expirée
    await addSubscription(ID.agencyTrial, 'starter', 'TRIAL', -2); // essai terminé : expiré
    await addSubscription(ID.agencyNoRenew, 'starter', 'ACTIVE', -3, { autoRenew: false }); // résiliée
    await addSubscription(ID.agencyOk, 'starter', 'ACTIVE', 20); // à jour
    await addSubscription(ID.agencyManage, 'pro', 'ACTIVE', 5);
    await addSubscription(ID.agencyFleet, 'pro', 'ACTIVE', 5);

    const values: string[] = [];
    const params: unknown[] = [ID.agencyFleet];
    for (let i = 0; i < 20; i += 1) {
      params.push(`cycle-${i}`);
      values.push(`($1, 'C-${i}', 'Dacia', 'Logan', $${params.length}, 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`);
    }
    await db.query(
      `INSERT INTO public.vehicles (agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
       VALUES ${values.join(', ')}`,
      params
    );
  });

  afterAll(async () => {
    await db?.close();
  });

  describe('grille tarifaire', () => {
    it('bornes sans chevauchement et nom aligné sur l’application', async () => {
      const { rows } = await db.query<{ slug: string; min_vehicles: number; max_vehicles: number; name: string }>(
        `SELECT slug, min_vehicles, max_vehicles, name FROM public.subscription_plans ORDER BY sort_order`
      );
      expect(rows.map((r) => [r.slug, r.min_vehicles, r.max_vehicles])).toEqual([
        ['starter', 1, 15],
        ['pro', 16, 25],
        ['business', 26, 35],
        ['unlimited', 36, 45],
      ]);
      expect(rows[3].name).toBe('Concession Premium');
    });

    it('aucune fonctionnalité promise sans fonction réelle (API, ERP, multi-agences, visibilité garantie)', async () => {
      const { rows } = await db.query<{ f: string }>(
        `SELECT f.value AS f FROM public.subscription_plans, jsonb_array_elements_text(features) AS f(value)`
      );
      expect(rows.map((r) => r.f).join('\n')).not.toMatch(/ERP|\bAPI\b|multi-agences|succursales|garantie|commission|proforma/i);
    });
  });

  describe('process_subscription_lifecycle', () => {
    it('simulation : annonce les changements sans rien écrire', async () => {
      const result = (await call(db, `public.process_subscription_lifecycle(false)`)) as Json;
      expect(result).toMatchObject({ applied: false, toPastDue: 1, toCancelled: 1, trialsExpired: 1, toExpired: 1 });
      expect((await subscription(db, ID.agencyLate)).status).toBe('ACTIVE');
    });

    it('applique retard, résiliation, fin d’essai et expiration, avec journal', async () => {
      const result = await call(db, `public.process_subscription_lifecycle(true)`);
      expect(result).toMatchObject({ applied: true, toPastDue: 1, toCancelled: 1, trialsExpired: 1, toExpired: 1 });

      expect((await subscription(db, ID.agencyLate)).status).toBe('PAST_DUE');
      expect((await subscription(db, ID.agencyGrace)).status).toBe('EXPIRED');
      expect((await subscription(db, ID.agencyTrial)).status).toBe('EXPIRED');
      expect((await subscription(db, ID.agencyNoRenew)).status).toBe('CANCELLED');
      expect((await subscription(db, ID.agencyOk)).status).toBe('ACTIVE');

      const { rows } = await db.query<{ action: string }>(
        `SELECT action FROM public.audit_logs WHERE entity_type = 'agency_subscription' AND action LIKE 'SUBSCRIPTION_%' ORDER BY action`
      );
      expect(rows.map((r) => r.action).sort()).toEqual(['SUBSCRIPTION_CANCELLED', 'SUBSCRIPTION_EXPIRED', 'SUBSCRIPTION_EXPIRED', 'SUBSCRIPTION_PAST_DUE']);
    });

    it('idempotent : un second passage ne change plus rien', async () => {
      const result = await call(db, `public.process_subscription_lifecycle(true)`);
      expect(result).toMatchObject({ toPastDue: 0, toCancelled: 0, trialsExpired: 0, toExpired: 0 });
    });

    it('réservée au serveur', async () => {
      const error = await errorOf(asRole(db, 'authenticated', ID.admin, (tx) => tx.query(`SELECT public.process_subscription_lifecycle(true)`)));
      expect(error).toMatch(/permission denied/i);
    });
  });

  describe('subscription_reminder_candidates', () => {
    it('retard et expiration récents, une relance par type et par échéance', async () => {
      const first = await db.query<{ agency_id: string; kind: string }>(`SELECT agency_id, kind FROM public.subscription_reminder_candidates()`);
      const kinds = Object.fromEntries(first.rows.map((r) => [r.agency_id, r.kind]));
      expect(kinds[ID.agencyLate]).toBe('PAST_DUE');
      expect(kinds[ID.agencyGrace]).toBe('EXPIRED');
      expect(kinds[ID.agencyTrial]).toBe('EXPIRED');
      expect(kinds[ID.agencyNoRenew]).toBeUndefined(); // résiliée : aucune relance
      expect(kinds[ID.agencyOk]).toBeUndefined(); // échéance dans 20 jours

      await db.query(
        `INSERT INTO public.subscription_reminders (agency_id, kind, cycle_end)
         SELECT agency_id, kind, billing_cycle_end FROM public.subscription_reminder_candidates() WHERE agency_id = $1`,
        [ID.agencyLate]
      );
      const second = await db.query<{ agency_id: string }>(`SELECT agency_id FROM public.subscription_reminder_candidates()`);
      expect(second.rows.map((r) => r.agency_id)).not.toContain(ID.agencyLate);
    });

    it('échéance proche : J-7 puis J-1, abonnement à jour exclu', async () => {
      const due = await db.query<{ kind: string; days_left: number }>(
        `SELECT kind, days_left FROM public.subscription_reminder_candidates() WHERE agency_id = $1`,
        [ID.agencyManage]
      );
      expect(due.rows).toEqual([{ kind: 'DUE_SOON_7', days_left: 5 }]);
      await db.query(`UPDATE public.agency_subscriptions SET billing_cycle_end = $2::date WHERE agency_id = $1`, [ID.agencyManage, day(1)]);
      const soon = await db.query<{ kind: string }>(
        `SELECT kind FROM public.subscription_reminder_candidates() WHERE agency_id = $1`,
        [ID.agencyManage]
      );
      expect(soon.rows).toEqual([{ kind: 'DUE_SOON_1' }]);
      await db.query(`UPDATE public.agency_subscriptions SET billing_cycle_end = $2::date WHERE agency_id = $1`, [ID.agencyManage, day(5)]);
    });
  });

  describe('admin_manage_subscription', () => {
    it('action inconnue refusée ; agence introuvable signalée', async () => {
      expect(await errorOf(manage(db, ID.agencyManage, 'delete_everything'))).toMatch(/SUBSCRIPTION_ACTION_INVALID/);
      expect(await manage(db, '20000000-0000-4000-8000-0000000000ff', 'cancel', { reason: 'test' })).toMatchObject({ ok: false, code: 'not_found' });
    });

    it('changement direct : motif obligatoire, contrôle de la flotte, référence si montant', async () => {
      expect(await manage(db, ID.agencyManage, 'change_plan', { plan: 'business' })).toMatchObject({ ok: false, code: 'reason_required' });
      expect(await manage(db, ID.agencyFleet, 'change_plan', { plan: 'starter', reason: 'Rétrogradation' })).toMatchObject({
        ok: false,
        code: 'fleet_exceeds_plan',
        vehicles: 20,
        max_vehicles: 15,
      });
      expect(await manage(db, ID.agencyManage, 'change_plan', { plan: 'business', reason: 'Accord', amount: 500 })).toMatchObject({
        ok: false,
        code: 'payment_reference_required',
      });
      expect((await subscription(db, ID.agencyManage)).slug).toBe('pro');
    });

    it('changement direct valide : formule appliquée, ligne de registre « régularisation », audit', async () => {
      const result = await manage(db, ID.agencyManage, 'change_plan', { plan: 'business', reason: 'Geste commercial' });
      expect(result).toMatchObject({ ok: true, status: 'ACTIVE' });
      expect((await subscription(db, ID.agencyManage)).slug).toBe('business');

      const { rows } = await db.query<{ kind: string; amount: string; note: string; recorded_by: string }>(
        `SELECT kind, amount::text, note, recorded_by FROM public.subscription_payments WHERE agency_id = $1`,
        [ID.agencyManage]
      );
      expect(rows).toEqual([{ kind: 'ADJUSTMENT', amount: '0.00', note: 'Geste commercial', recorded_by: ID.admin }]);

      const audit = await db.query<{ metadata: { reason: string; before: { plan: string }; after: { plan: string } } }>(
        `SELECT metadata FROM public.audit_logs WHERE action = 'SUBSCRIPTION_CHANGE_PLAN' AND agency_id = $1`,
        [ID.agencyManage]
      );
      expect(audit.rows[0].metadata).toMatchObject({ reason: 'Geste commercial', before: { plan: 'pro' }, after: { plan: 'business' } });
    });

    it('paiement enregistré : référence obligatoire, période prolongée depuis l’échéance, registre', async () => {
      const before = await subscription(db, ID.agencyManage);
      expect(await manage(db, ID.agencyManage, 'record_payment', {})).toMatchObject({ ok: false, code: 'payment_reference_required' });
      expect(await manage(db, ID.agencyManage, 'record_payment', { reference: 'VIR-1', months: 13 })).toMatchObject({ ok: false, code: 'months_invalid' });

      const result = await manage(db, ID.agencyManage, 'record_payment', { reference: 'VIR-1', months: 2 });
      expect(result).toMatchObject({ ok: true, status: 'ACTIVE' });
      const after = await subscription(db, ID.agencyManage);
      expect(new Date(after.end).getTime()).toBeGreaterThan(new Date(before.end).getTime() + 55 * 86_400_000);

      const { rows } = await db.query<{ kind: string; amount: string; payment_reference: string }>(
        `SELECT kind, amount::text, payment_reference FROM public.subscription_payments WHERE agency_id = $1 AND kind = 'RENEWAL'`,
        [ID.agencyManage]
      );
      expect(rows).toEqual([{ kind: 'RENEWAL', amount: '1000.00', payment_reference: 'VIR-1' }]); // 2 × 500 MAD
    });

    it('un abonnement en retard repart d’aujourd’hui et redevient actif', async () => {
      const result = await manage(db, ID.agencyLate, 'record_payment', { reference: 'VIR-2', months: 1 });
      expect(result).toMatchObject({ ok: true, status: 'ACTIVE' });
      const sub = await subscription(db, ID.agencyLate);
      expect(sub.status).toBe('ACTIVE');
      expect(sub.end >= day(28) && sub.end <= day(31)).toBe(true);
    });

    it('essai : durée bornée, formule obligatoire, statut TRIAL sans paiement', async () => {
      expect(await manage(db, ID.agencyTrial, 'start_trial', { reason: 'Essai', days: 200 })).toMatchObject({ ok: false, code: 'days_invalid' });
      const result = await manage(db, ID.agencyTrial, 'start_trial', { reason: 'Essai gratuit', days: 14, plan: 'starter' });
      expect(result).toMatchObject({ ok: true, status: 'TRIAL' });
      const sub = await subscription(db, ID.agencyTrial);
      expect(sub.end).toBe(day(14));
    });

    it('limite sur mesure : jamais sous la flotte actuelle, effacée avec null', async () => {
      expect(await manage(db, ID.agencyFleet, 'set_custom_limit', { reason: 'Devis', limit: 10 })).toMatchObject({ ok: false, code: 'limit_below_fleet' });
      expect(await manage(db, ID.agencyFleet, 'set_custom_limit', { limit: 60 })).toMatchObject({ ok: false, code: 'reason_required' });
      expect(await manage(db, ID.agencyFleet, 'set_custom_limit', { reason: 'Devis 60 véhicules', limit: 60 })).toMatchObject({ ok: true });
      expect((await subscription(db, ID.agencyFleet)).limit).toBe(60);
      await manage(db, ID.agencyFleet, 'set_custom_limit', { reason: 'Fin du devis', limit: null });
      expect((await subscription(db, ID.agencyFleet)).limit).toBeNull();
    });

    it('résiliation avec motif, renouvellement automatique', async () => {
      expect(await manage(db, ID.agencyOk, 'cancel', {})).toMatchObject({ ok: false, code: 'reason_required' });
      expect(await manage(db, ID.agencyOk, 'set_auto_renew', {})).toMatchObject({ ok: false, code: 'auto_renew_required' });
      expect(await manage(db, ID.agencyOk, 'set_auto_renew', { autoRenew: false })).toMatchObject({ ok: true });
      expect((await subscription(db, ID.agencyOk)).auto_renew).toBe(false);
      expect(await manage(db, ID.agencyOk, 'cancel', { reason: 'Départ de la plateforme' })).toMatchObject({ ok: true, status: 'CANCELLED' });
    });

    it('réservée au serveur (service_role)', async () => {
      const error = await errorOf(
        asRole(db, 'authenticated', ID.admin, (tx) =>
          tx.query(`SELECT public.admin_manage_subscription($1, 'cancel', $2, 'x')`, [ID.agencyOk, ID.admin])
        )
      );
      expect(error).toMatch(/permission denied/i);
    });
  });

  describe('admin_decide_plan_change et registre', () => {
    async function createRequest(): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO public.subscription_change_requests (agency_id, requested_plan_id, amount_due)
         SELECT $1, id, price_monthly FROM public.subscription_plans WHERE slug = 'business' RETURNING id`,
        [ID.agencyRequest]
      );
      return rows[0].id;
    }

    it('la validation exige la référence du paiement ; une seule ligne de registre par demande', async () => {
      await addSubscription(ID.agencyRequest, 'starter', 'ACTIVE', 10);
      const requestId = await createRequest();
      expect(await call(db, `public.admin_decide_plan_change($1, 'APPROVED', $2, NULL, NULL)`, [requestId, ID.admin])).toMatchObject({
        ok: false,
        code: 'payment_reference_required',
      });
      expect((await subscription(db, ID.agencyRequest)).slug).toBe('starter');

      expect(await call(db, `public.admin_decide_plan_change($1, 'APPROVED', $2, 'VIR-777', 'Reçu')`, [requestId, ID.admin])).toMatchObject({ ok: true });
      expect((await subscription(db, ID.agencyRequest)).slug).toBe('business');
      expect(await call(db, `public.admin_decide_plan_change($1, 'APPROVED', $2, 'VIR-777', NULL)`, [requestId, ID.admin])).toMatchObject({
        ok: false,
        code: 'already_decided',
      });

      const { rows } = await db.query<{ kind: string; amount: string; payment_reference: string; change_request_id: string }>(
        `SELECT kind, amount::text, payment_reference, change_request_id FROM public.subscription_payments WHERE agency_id = $1`,
        [ID.agencyRequest]
      );
      expect(rows).toEqual([{ kind: 'PLAN_CHANGE', amount: '500.00', payment_reference: 'VIR-777', change_request_id: requestId }]);
    });

    it('le refus n’écrit rien dans le registre', async () => {
      const { rows: before } = await db.query(`SELECT 1 FROM public.subscription_payments WHERE agency_id = $1`, [ID.agencyRequest]);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO public.subscription_change_requests (agency_id, requested_plan_id, amount_due)
         SELECT $1, id, price_monthly FROM public.subscription_plans WHERE slug = 'pro' RETURNING id`,
        [ID.agencyRequest]
      );
      expect(await call(db, `public.admin_decide_plan_change($1, 'REJECTED', $2, NULL, 'Non payé')`, [rows[0].id, ID.admin])).toMatchObject({ ok: true });
      const { rows: after } = await db.query(`SELECT 1 FROM public.subscription_payments WHERE agency_id = $1`, [ID.agencyRequest]);
      expect(after).toHaveLength(before.length);
    });

    it('registre : une agence ne lit que ses paiements ; l’administration lit tout ; aucune écriture directe', async () => {
      const seenByMember = await asRole(db, 'authenticated', ID.member, async (tx) =>
        (await tx.query<{ agency_id: string }>(`SELECT DISTINCT agency_id FROM public.subscription_payments`)).rows.map((r) => r.agency_id)
      );
      expect(seenByMember).toEqual([ID.agencyLate]);

      const seenByAdmin = await asRole(db, 'authenticated', ID.admin, async (tx) =>
        (await tx.query(`SELECT 1 FROM public.subscription_payments`)).rows.length
      );
      expect(seenByAdmin).toBeGreaterThanOrEqual(3);

      expect(await errorOf(asRole(db, 'anon', null, (tx) => tx.query(`SELECT 1 FROM public.subscription_payments`)))).toMatch(/permission denied/i);
      expect(
        await errorOf(
          asRole(db, 'authenticated', ID.member, (tx) =>
            tx.query(
              `INSERT INTO public.subscription_payments (agency_name, plan_name, kind, period_start, period_end) VALUES ('x', 'x', 'RENEWAL', now(), now())`
            )
          )
        )
      ).toMatch(/permission denied/i);
    });

    it('un paiement encaissé sans référence est refusé par la base', async () => {
      const error = await errorOf(
        db.query(
          `INSERT INTO public.subscription_payments (agency_name, plan_name, kind, amount, period_start, period_end)
           VALUES ('x', 'x', 'RENEWAL', 300, now(), now())`
        )
      );
      expect(error).toMatch(/check constraint/i);
    });
  });
});
