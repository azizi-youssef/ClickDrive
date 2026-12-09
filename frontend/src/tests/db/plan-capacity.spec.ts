import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase, errorOf } from './harness';

/**
 * Migration 20261212000100 : capacité des formules modifiable par l'administration (admin_set_plan_capacity) et palier
 * « déduit » lu dans les formules au lieu de seuils codés en dur dans enforce_vehicle_capacity().
 * Les tests s'enchaînent : chacun part de l'état laissé par le précédent (indiqué en tête).
 */

const ID = {
  admin: '00000000-0000-4000-8000-0000000003f1',
  agencyBusiness: '31000000-0000-4000-8000-00000000000a',
  agencyCustom: '31000000-0000-4000-8000-00000000000b',
  agencyFree: '31000000-0000-4000-8000-00000000000c',
} as const;

type Json = Record<string, unknown>;
let counter = 0;

async function setCapacity(db: PGlite, slug: string, max: number | null, reason: string | null = 'Révision de la grille') {
  const { rows } = await db.query<{ result: Json }>(`SELECT public.admin_set_plan_capacity($1, $2, $3, $4) AS result`, [slug, max, ID.admin, reason]);
  return rows[0].result;
}

async function plans(db: PGlite) {
  const { rows } = await db.query<{ slug: string; min_vehicles: number; max_vehicles: number | null }>(
    `SELECT slug, min_vehicles, max_vehicles FROM public.subscription_plans ORDER BY sort_order`
  );
  return rows;
}

async function insertVehicles(db: PGlite, agencyId: string, count: number) {
  const values: string[] = [];
  const params: unknown[] = [agencyId];
  for (let i = 0; i < count; i += 1) {
    counter += 1;
    params.push(`plan-cap-${counter}`);
    values.push(`($1, 'P-${counter}', 'Dacia', 'Logan', $${params.length}, 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`);
  }
  await db.query(
    `INSERT INTO public.vehicles (agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
     VALUES ${values.join(', ')}`,
    params
  );
}

describe('Capacité des formules modifiable par l’administration', () => {
  let db: PGlite;

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;

    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'admin.plan@test.invalid')`, [ID.admin]);
    await db.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.admin]);
    for (const [id, name, slug] of [
      [ID.agencyBusiness, 'Formule Business', 'plan-business'],
      [ID.agencyCustom, 'Limite sur mesure', 'plan-custom'],
      [ID.agencyFree, 'Sans abonnement', 'plan-free'],
    ]) {
      await db.query(
        `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
         VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`,
        [id, name, slug, `${slug}@test.invalid`]
      );
    }
    for (const [agency, plan, custom] of [
      [ID.agencyBusiness, 'business', null],
      [ID.agencyCustom, 'business', 38],
    ] as const) {
      await db.query(
        `INSERT INTO public.agency_subscriptions (agency_id, plan_id, status, custom_vehicle_limit)
         SELECT $1, id, 'ACTIVE', $3 FROM public.subscription_plans WHERE slug = $2`,
        [agency, plan, custom]
      );
    }
  });

  afterAll(async () => {
    await db?.close();
  });

  it('la migration ne change aucune formule : grille 15 / 25 / 35 / 45, plages continues', async () => {
    const rows = await plans(db);
    expect(rows.map((plan) => [plan.slug, plan.max_vehicles])).toEqual([
      ['starter', 15],
      ['pro', 25],
      ['business', 35],
      ['unlimited', 45],
    ]);
    for (let i = 1; i < rows.length; i += 1) expect(rows[i].min_vehicles).toBe((rows[i - 1].max_vehicles ?? 0) + 1);
  });

  it('refus : motif absent ou trop court, capacité invalide, formule inconnue', async () => {
    expect(await setCapacity(db, 'pro', 26, null)).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await setCapacity(db, 'pro', 26, 'ab')).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await setCapacity(db, 'pro', 0)).toMatchObject({ ok: false, code: 'capacity_invalid' });
    expect(await setCapacity(db, 'pro', 10_001)).toMatchObject({ ok: false, code: 'capacity_invalid' });
    expect(await setCapacity(db, 'pro', null)).toMatchObject({ ok: false, code: 'capacity_invalid' });
    expect(await setCapacity(db, 'inconnue', 30)).toMatchObject({ ok: false, code: 'plan_unavailable' });
    expect((await plans(db)).map((plan) => plan.max_vehicles)).toEqual([15, 25, 35, 45]);
  });

  it('refus : l’ordre des formules est conservé (ni trou ni chevauchement)', async () => {
    expect(await setCapacity(db, 'pro', 15)).toMatchObject({ ok: false, code: 'below_previous_plan', bound: 15 });
    expect(await setCapacity(db, 'pro', 10)).toMatchObject({ ok: false, code: 'below_previous_plan' });
    expect(await setCapacity(db, 'pro', 35)).toMatchObject({ ok: false, code: 'above_next_plan', bound: 35 });
    expect(await setCapacity(db, 'starter', 25)).toMatchObject({ ok: false, code: 'above_next_plan' });
    expect((await plans(db)).map((plan) => plan.max_vehicles)).toEqual([15, 25, 35, 45]);
  });

  it('modification valide : capacité mise à jour, minimum de la formule suivante recalculé, audit complet', async () => {
    expect(await setCapacity(db, 'pro', 28, 'Alignement sur l’offre commerciale')).toMatchObject({ ok: true, changed: true, maxVehicles: 28 });
    const rows = await plans(db);
    const bySlug = Object.fromEntries(rows.map((plan) => [plan.slug, plan]));
    expect(bySlug.pro.max_vehicles).toBe(28);
    expect(bySlug.business.min_vehicles).toBe(29); // suit « Pro » (28 + 1)
    expect(bySlug.business.max_vehicles).toBe(35); // les autres formules ne bougent pas
    expect(bySlug.unlimited.min_vehicles).toBe(36);
    expect(bySlug.starter.max_vehicles).toBe(15);

    const { rows: audit } = await db.query<{ user_id: string; action: string; metadata: { before: Json; after: Json; reason: string; slug: string } }>(
      `SELECT user_id, action, metadata FROM public.audit_logs WHERE action = 'SUBSCRIPTION_PLAN_CAPACITY_UPDATED'`
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].user_id).toBe(ID.admin);
    expect(audit[0].metadata).toMatchObject({
      slug: 'pro',
      reason: 'Alignement sur l’offre commerciale',
      before: { maxVehicles: 25, nextMinVehicles: 26 },
      after: { maxVehicles: 28, nextMinVehicles: 29 },
    });
  });

  it('valeur identique : aucun changement, rien au journal', async () => {
    expect(await setCapacity(db, 'pro', 28)).toMatchObject({ ok: true, changed: false });
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.audit_logs WHERE action = 'SUBSCRIPTION_PLAN_CAPACITY_UPDATED'`);
    expect(rows[0].n).toBe(1);
  });

  it('refus : une agence abonnée dépasserait la nouvelle capacité ; la limite sur mesure l’exempte', async () => {
    await insertVehicles(db, ID.agencyBusiness, 30); // « Business » (35), sans limite sur mesure
    await insertVehicles(db, ID.agencyCustom, 30); // « Business » mais limite sur mesure 38 : non concernée
    // 29 respecte l'ordre des formules (> « Pro » 28) mais une agence a déjà 30 véhicules
    expect(await setCapacity(db, 'business', 29)).toMatchObject({ ok: false, code: 'agencies_exceed', agencies: 1, vehicles: 30 });
    expect((await plans(db)).find((plan) => plan.slug === 'business')?.max_vehicles).toBe(35);
    // 30 : la flotte tient exactement (plafond atteint, aucune infraction)
    expect(await setCapacity(db, 'business', 30)).toMatchObject({ ok: true, changed: true });
    // augmenter n'est jamais bloqué par les flottes
    expect(await setCapacity(db, 'business', 40)).toMatchObject({ ok: true, changed: true });
    expect((await plans(db)).find((plan) => plan.slug === 'unlimited')?.min_vehicles).toBe(41);
  });

  it('le palier déduit suit la capacité des formules : « Starter » à 12 bloque le 13e véhicule d’une agence sans abonnement', async () => {
    await insertVehicles(db, ID.agencyFree, 12);
    // avant : 12 véhicules → starter (15) : un 13e serait accepté
    expect(await setCapacity(db, 'starter', 12)).toMatchObject({ ok: true, changed: true });
    expect(await errorOf(insertVehicles(db, ID.agencyFree, 1))).toContain('VEHICLE_CAPACITY_REACHED');
    // « Starter » relevé à 20 : le même ajout est de nouveau possible (pro = 28 > 20, ordre respecté)
    expect(await setCapacity(db, 'starter', 20)).toMatchObject({ ok: true });
    await insertVehicles(db, ID.agencyFree, 1);
  });

  it('privilèges : seule la clé service-role peut modifier une capacité', async () => {
    for (const role of ['anon', 'authenticated'] as const) {
      const error = await errorOf(asRole(db, role, ID.admin, (tx) => tx.query(`SELECT public.admin_set_plan_capacity('pro', 27, $1, 'test')`, [ID.admin])));
      expect(error).toMatch(/permission denied/i);
    }
    const { rows } = await asRole(db, 'service_role', null, (tx) =>
      tx.query<{ result: Json }>(`SELECT public.admin_set_plan_capacity('pro', 28, $1, 'idempotent') AS result`, [ID.admin])
    );
    expect(rows[0].result).toMatchObject({ ok: true });
  });
});
