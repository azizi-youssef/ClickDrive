import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase } from './harness';

/**
 * Séparation images publiques / documents privés dans Supabase Storage, sur le schéma issu des migrations :
 * - seuls les buckets d'images (avatars, logos, photos de véhicules) sont publics, et n'acceptent que JPEG/PNG/WebP ;
 * - tout autre bucket (contrats, pièces d'identité…) est privé ;
 * - aucun rôle navigateur (anon / authenticated) ne peut écrire dans un bucket : les envois passent par le serveur.
 */

const PUBLIC_IMAGE_BUCKETS = ['klickdrive-profile-avatars', 'klickdrive-agency-logos', 'vehicles'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

let db: PGlite;

beforeAll(async () => {
  const created = await createTestDatabase();
  const failed = created.migrations.find((report) => !report.ok);
  if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
  db = created.db;
});

afterAll(async () => {
  await db?.close();
});

describe('Buckets Storage : images publiques, documents privés', () => {
  it('les seuls buckets publics sont les buckets d’images connus', async () => {
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM storage.buckets WHERE public ORDER BY id`);
    expect(rows.map((row) => row.id).sort()).toEqual([...PUBLIC_IMAGE_BUCKETS].sort());
  });

  it.each(PUBLIC_IMAGE_BUCKETS)('le bucket public « %s » n’accepte que des images JPEG, PNG ou WebP', async (id) => {
    const { rows } = await db.query<{ allowed_mime_types: string[] | null }>(
      `SELECT allowed_mime_types FROM storage.buckets WHERE id = $1`,
      [id]
    );
    expect(rows).toHaveLength(1);
    const allowed = rows[0]!.allowed_mime_types ?? [];
    expect(allowed.length).toBeGreaterThan(0);
    for (const type of allowed) expect(IMAGE_TYPES).toContain(type);
  });

  it('le bucket des contrats est privé et limité aux PDF et DOCX', async () => {
    const { rows } = await db.query<{ public: boolean; allowed_mime_types: string[] }>(
      `SELECT public, allowed_mime_types FROM storage.buckets WHERE id = 'clickdrive-contracts'`
    );
    expect(rows[0]!.public).toBe(false);
    expect(rows[0]!.allowed_mime_types).toEqual([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
  });

  it('aucune politique n’autorise anon ou authenticated à écrire dans storage.objects', async () => {
    const { rows } = await db.query<{ policyname: string; cmd: string; roles: string[] }>(
      `SELECT policyname, cmd, roles::text[] AS roles FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'`
    );
    const writers = rows.filter((row) => ['INSERT', 'UPDATE', 'DELETE', 'ALL'].includes(row.cmd));
    expect(writers.map((row) => row.policyname)).toEqual([]);
  });

  it.each(['anon', 'authenticated'] as const)('le rôle %s ne peut pas déposer un objet dans un bucket', async (role) => {
    for (const bucket of ['vehicles', 'clickdrive-contracts', 'klickdrive-agency-logos']) {
      const message = await asRole(db, role, role === 'anon' ? null : '00000000-0000-4000-8000-0000000000aa', async (tx) => {
        try {
          await tx.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ($1, 'intrus.jpg')`, [bucket]);
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      });
      expect(message, `${role} → ${bucket}`).toMatch(/row-level security|permission denied/i);
    }
  });

  it('un visiteur anonyme ne peut lister aucun objet du bucket privé des contrats', async () => {
    await db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('clickdrive-contracts', 'generated/10000000-0000-4000-8000-00000000000a/contrat.pdf')`);
    const rows = await asRole(db, 'anon', null, async (tx) =>
      (await tx.query(`SELECT name FROM storage.objects WHERE bucket_id = 'clickdrive-contracts'`)).rows
    );
    expect(rows).toEqual([]);
  });
});
