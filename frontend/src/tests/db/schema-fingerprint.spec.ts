import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestDatabase, SUPABASE_DIR } from './harness';

/**
 * Génère l'empreinte du schéma reconstruit depuis les migrations du dépôt (à comparer à celle de la base hébergée).
 * Inactif par défaut : FINGERPRINT_OUT=depot.json npx vitest run src/tests/db/schema-fingerprint.spec.ts
 */
describe('Empreinte de schéma du dépôt', () => {
  it.skipIf(!process.env.FINGERPRINT_OUT)('écrit le fichier demandé', async () => {
    const { db } = await createTestDatabase();
    const sql = readFileSync(path.join(SUPABASE_DIR, 'scripts', 'schema-fingerprint.sql'), 'utf8');
    const { rows } = await db.query<{ fingerprint: Record<string, string> }>(sql);
    const fingerprint = rows[0]!.fingerprint;
    expect(Object.keys(fingerprint).length).toBeGreaterThan(100);
    writeFileSync(process.env.FINGERPRINT_OUT!, JSON.stringify(fingerprint, null, 1));
    await db.close();
  }, 120000);
});
