import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase, errorOf } from './harness';

/**
 * Migration 20261213000100 : le limiteur SQL accepte les limites élevées. Régression de l'audit GPS (V-01) :
 * le webhook GPS demande 1 200 req/min ; avec l'ancien plafond (1 000), le limiteur levait une exception et la route
 * répondait 503 en production sans Upstash. La limite ci-dessous est celle de lib/tracking/webhook.ts.
 */
const WEBHOOK_LIMIT = 1200;
const key = (name: string) => createHash('sha256').update(name).digest('hex');

describe('Limiteur de débit SQL — limites élevées (webhook GPS)', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = (await createTestDatabase()).db;
  });
  afterAll(async () => {
    await db?.close();
  });

  const consume = (tx: { query: PGlite['query'] }, hash: string, limit: number) =>
    tx.query<{ allowed: boolean; retry_after_sec: number }>(
      `SELECT * FROM public.consume_api_rate_limit($1, $2, 60)`,
      [hash, limit]
    );

  it('accepte la limite du webhook GPS (1 200) et compte normalement', async () => {
    const { rows } = await asRole(db, 'service_role', null, (tx) => consume(tx, key('tracking-webhook:traccar:1.2.3.4'), WEBHOOK_LIMIT));
    expect(rows[0]?.allowed).toBe(true);
  });

  it('refuse toujours au-delà de la limite demandée', async () => {
    const result = await asRole(db, 'service_role', null, async (tx) => {
      const hash = key('limit-of-two');
      const first = await consume(tx, hash, 2);
      const second = await consume(tx, hash, 2);
      const third = await consume(tx, hash, 2);
      return [first.rows[0]?.allowed, second.rows[0]?.allowed, third.rows[0]?.allowed];
    });
    expect(result).toEqual([true, true, false]);
  });

  it('garde un plafond (limite > 100 000 refusée) et reste réservé au service_role', async () => {
    const tooHigh = await errorOf(asRole(db, 'service_role', null, (tx) => consume(tx, key('x'), 100_001)));
    expect(tooHigh).toMatch(/Invalid rate limit request/);
    for (const role of ['anon', 'authenticated'] as const) {
      const message = await errorOf(asRole(db, role, null, (tx) => consume(tx, key('y'), 10)));
      expect(message, role).toMatch(/permission denied|Invalid rate limit request/i);
    }
  });
});
