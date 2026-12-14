import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDatabase, errorOf } from './harness';

/**
 * Migration 20261216000100 : voitures et motos ont chacune leur quota. Starter (15) = 15 voitures ET 15 motos.
 * Cas réel : une agence Starter avec 15 voitures ne pouvait plus ajouter aucune moto.
 */

const AGENCY = '42000000-0000-4000-8000-00000000000a';
const AGENCY_FREE = '42000000-0000-4000-8000-00000000000b';
let counter = 0;

async function insertVehicles(db: PGlite, agencyId: string, count: number, type: 'CAR' | 'MOTORCYCLE') {
  for (let i = 0; i < count; i += 1) {
    counter += 1;
    await db.query(
      `INSERT INTO public.vehicles (agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published, vehicle_type, engine_cc)
       VALUES ($1, $2, 'Marque', 'Modèle', $3, 2025, $4, 'MANUAL', 'GASOLINE', 300, true, $5, $6)`,
      [agencyId, `PT-${counter}`, `pt-${counter}`, type === 'CAR' ? 'Économique' : 'Scooter', type, type === 'MOTORCYCLE' ? 125 : null]
    );
  }
}

async function count(db: PGlite, agencyId: string, type: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.vehicles WHERE agency_id = $1 AND vehicle_type = $2`,
    [agencyId, type]
  );
  return rows[0].n;
}

describe('Quotas indépendants voitures / motos (enforce_vehicle_capacity)', () => {
  let db: PGlite;

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', 'ACTIVE')`;
    await db.query(agency, [AGENCY, 'Starter', 'pt-starter', 'starter@test.invalid']);
    await db.query(agency, [AGENCY_FREE, 'Sans abonnement', 'pt-free', 'free@test.invalid']);
    await db.query(
      `INSERT INTO public.agency_subscriptions (agency_id, plan_id, status)
       SELECT $1, id, 'ACTIVE' FROM public.subscription_plans WHERE slug = 'starter'`,
      [AGENCY]
    );
  });

  afterAll(async () => {
    await db?.close();
  });

  it('15 voitures n’empêchent plus d’ajouter des motos (Starter = 15 + 15)', async () => {
    await insertVehicles(db, AGENCY, 15, 'CAR');
    await insertVehicles(db, AGENCY, 15, 'MOTORCYCLE');
    expect(await count(db, AGENCY, 'CAR')).toBe(15);
    expect(await count(db, AGENCY, 'MOTORCYCLE')).toBe(15);
  });

  it('chaque type garde sa propre limite : 16e voiture et 16e moto refusées', async () => {
    expect(await errorOf(insertVehicles(db, AGENCY, 1, 'CAR'))).toContain('VEHICLE_CAPACITY_REACHED');
    expect(await errorOf(insertVehicles(db, AGENCY, 1, 'MOTORCYCLE'))).toContain('VEHICLE_CAPACITY_REACHED');
  });

  it('changer le type d’un véhicule vers un type plein est refusé', async () => {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM public.vehicles WHERE agency_id = $1 AND vehicle_type = 'CAR' LIMIT 1`,
      [AGENCY]
    );
    const error = await errorOf(
      db.query(`UPDATE public.vehicles SET vehicle_type = 'MOTORCYCLE', category = 'Scooter', engine_cc = 125 WHERE id = $1`, [rows[0].id])
    );
    expect(error).toMatch(/VEHICLE_CAPACITY_REACHED|motorcycle|moto/i);
    expect(await count(db, AGENCY, 'CAR')).toBe(15);
  });

  it('sans abonnement : le palier se lit sur le type le plus nombreux', async () => {
    await insertVehicles(db, AGENCY_FREE, 15, 'CAR');
    // 15 voitures = palier Starter : les motos restent possibles jusqu'à 15
    await insertVehicles(db, AGENCY_FREE, 3, 'MOTORCYCLE');
    expect(await count(db, AGENCY_FREE, 'MOTORCYCLE')).toBe(3);
  });
});
