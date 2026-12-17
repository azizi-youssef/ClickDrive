import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase, errorOf } from './harness';

/** Migration 20261217000100 : battements des tâches planifiées (service_role uniquement) */
describe('Supervision des tâches : battements', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = (await createTestDatabase()).db;
  });
  afterAll(async () => {
    await db?.close();
  });

  it('compte les échecs consécutifs, les remet à zéro au succès et tronque le message', async () => {
    const rows = await asRole(db, 'service_role', null, async (tx) => {
      await tx.query(`SELECT public.record_job_heartbeat('tracking', 'failed', 50, $1)`, ['x'.repeat(500)]);
      await tx.query(`SELECT public.record_job_heartbeat('tracking', 'failed', 60, 'boom')`);
      const failing = (await tx.query<{ consecutive_failures: number }>(`SELECT * FROM public.list_job_heartbeats()`)).rows[0]!;
      await tx.query(`SELECT public.record_job_heartbeat('tracking', 'ok', 40)`);
      const healed = (await tx.query<{ consecutive_failures: number; last_error: string | null; run_count: string }>(`SELECT * FROM public.list_job_heartbeats()`)).rows[0]!;
      return { failing, healed };
    });
    expect(rows.failing.consecutive_failures).toBe(2);
    expect(rows.healed.consecutive_failures).toBe(0);
    expect(rows.healed.last_error).toBeNull();
    expect(Number(rows.healed.run_count)).toBe(3);
  });

  it('refuse un nom ou un statut invalide et ferme l\'accès aux autres rôles', async () => {
    expect(await errorOf(asRole(db, 'service_role', null, (tx) => tx.query(`SELECT public.record_job_heartbeat('Bad Name', 'ok', 1)`)))).toMatch(/Invalid job heartbeat/);
    expect(await errorOf(asRole(db, 'service_role', null, (tx) => tx.query(`SELECT public.record_job_heartbeat('tracking', 'weird', 1)`)))).toMatch(/Invalid job heartbeat/);
    for (const role of ['anon', 'authenticated'] as const) {
      expect(await errorOf(asRole(db, role, null, (tx) => tx.query(`SELECT * FROM public.list_job_heartbeats()`))), role).toMatch(/permission denied/i);
      expect(await errorOf(asRole(db, role, null, (tx) => tx.query(`SELECT * FROM private.job_heartbeats`))), role).toMatch(/permission denied/i);
    }
  });
});
