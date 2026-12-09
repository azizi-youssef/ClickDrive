import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { MIGRATIONS_DIR, createTestDatabase } from './harness';

/**
 * Migrations 20261210000200 (auth.uid() évalué une fois par requête) et 20261210000300 (index de clés étrangères) :
 * la forme des politiques change, leur logique non (la logique est couverte par rls.spec.ts et les suites d'accès).
 */
describe('RLS « initPlan » et index de clés étrangères', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = (await createTestDatabase()).db;
  });
  afterAll(async () => {
    await db?.close();
  });

  it('aucune politique du schéma public n’appelle auth.uid() nu', async () => {
    const { rows } = await db.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname FROM pg_policies
        WHERE schemaname = 'public'
          AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'auth\\.uid\\(\\)'
          AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) !~* 'select\\s+auth\\.uid\\(\\)'`
    );
    expect(rows).toEqual([]);
  });

  it('les politiques réécrites existent toujours, avec leur commande et leurs rôles', async () => {
    const { rows } = await db.query<{ policyname: string; cmd: string }>(
      `SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND policyname IN (
         'Members readable within authorized agency', 'Booking events readable by authorized participants',
         'Customers and authorized agency members read bookings', 'Profiles editable by owner',
         'Customers can review completed bookings', 'Agency admins and grantees read support grants')
       ORDER BY policyname`
    );
    expect(rows).toHaveLength(6);
    expect(rows.find((r) => r.policyname === 'Customers can review completed bookings')?.cmd).toBe('INSERT');
    expect(rows.find((r) => r.policyname === 'Profiles editable by owner')?.cmd).toBe('UPDATE');
  });

  it('la migration est idempotente : la rejouer ne change aucune politique et ne lève rien', async () => {
    const snapshot = () =>
      db.query(`SELECT policyname, roles::text, cmd, qual, with_check FROM pg_policies WHERE schemaname='public' ORDER BY 1, 2`);
    const before = await snapshot();
    await db.exec(readFileSync(path.join(MIGRATIONS_DIR, '20261210000200_rls_initplan_auth_uid.sql'), 'utf8'));
    await db.exec(readFileSync(path.join(MIGRATIONS_DIR, '20261210000300_foreign_key_indexes.sql'), 'utf8'));
    expect((await snapshot()).rows).toEqual(before.rows);
  });

  it.each([
    ['bookings', 'customer_id'],
    ['bookings', 'customer_email'],
    ['reviews', 'customer_id'],
    ['reviews', 'agency_id'],
    ['vehicle_images', 'vehicle_id'],
    ['vehicle_features', 'vehicle_id'],
    ['favorites', 'vehicle_id'],
    ['blocked_periods', 'vehicle_id'],
    ['maintenance_periods', 'agency_id'],
    ['pricing_rules', 'vehicle_id'],
    ['notifications', 'user_id'],
    ['audit_logs', 'user_id'],
    ['whatsapp_messages', 'agency_id'],
  ])('%s.%s est indexée en première colonne', async (table, column) => {
    const { rows } = await db.query(
      `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE i.indrelid = ('public.' || $1)::regclass AND a.attname = $2`,
      [table, column]
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
