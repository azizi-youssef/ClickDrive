import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDatabase } from './harness';

/**
 * Garde-fou des fonctions SECURITY DEFINER (audit du 17/12/2026, schéma reconstruit depuis les migrations : 108 fonctions).
 * Une fonction qui s'exécute avec les droits de son propriétaire est une porte : toute nouvelle fonction doit
 *  1. fixer son search_path ;  2. ne pas être ouverte à anon / PUBLIC sans décision explicite (listes ci-dessous) ;
 *  3. contrôler l'identité si un utilisateur connecté peut l'appeler.
 * Ajouter un élément à une liste = décision de sécurité à justifier dans la migration.
 */

/** Exécutables par anon : aides de politiques RLS (lecture seule, renvoient un booléen) et disponibilité publique */
const ANON_ALLOWED = [
  'audit_agency_access_change', 'can_read_agency_profile', 'guard_agency_sensitive_update', 'has_agency_permission',
  'has_platform_permission', 'is_admin', 'is_agency_member', 'is_super_admin', 'prevent_profile_role_change', 'vehicle_availability',
];
/** Exécutables par PUBLIC (droit par défaut conservé) : déclencheurs (non appelables directement) et aides de RLS */
const PUBLIC_ALLOWED = [
  'audit_agency_access_change', 'can_read_agency_profile', 'guard_agency_sensitive_update', 'is_admin', 'is_agency_member', 'prevent_profile_role_change',
];
/**
 * Ouvertes aux utilisateurs connectés SANS contrôle d'identité dans le corps :
 *  - expire_completed_bookings : applique une règle de date déterministe et idempotente (la même que la tâche planifiée),
 *    appelée par les routes d'agence avec la session de l'utilisateur ;
 *  - vehicle_availability : lecture de disponibilité, publique par conception.
 */
const AUTHENTICATED_WITHOUT_IDENTITY_CHECK = ['expire_completed_bookings', 'vehicle_availability'];

interface Row {
  fn: string;
  schema: string;
  config: string | null;
  anon: boolean;
  authenticated: boolean;
  public_exec: boolean;
  checks_identity: boolean;
  dynamic_sql: boolean;
}

describe('SECURITY DEFINER : garde-fou', () => {
  let db: PGlite;
  let rows: Row[];
  beforeAll(async () => {
    db = (await createTestDatabase()).db;
    rows = (
      await db.query<Row>(`
        SELECT p.proname AS fn, n.nspname AS schema, p.proconfig::text AS config,
               has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
               has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
               EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec,
               (p.prosrc ~* 'auth\\.(uid|role|jwt)\\(|has_access_permission|has_agency_permission|has_platform_permission|is_agency_member|is_super_admin|is_admin') AS checks_identity,
               (p.prosrc ~* 'execute\\s+(format|''|\\w)') AS dynamic_sql
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname IN ('public', 'private')
         ORDER BY 2, 1`)
    ).rows;
  }, 120000);
  afterAll(async () => {
    await db?.close();
  });

  it('recense les fonctions (le test ne passe pas à vide)', () => {
    expect(rows.length).toBeGreaterThan(80);
  });

  it("chaque fonction fixe son search_path", () => {
    expect(rows.filter((r) => !r.config?.includes('search_path')).map((r) => `${r.schema}.${r.fn}`)).toEqual([]);
  });

  it("aucun SQL dynamique (EXECUTE) dans une fonction SECURITY DEFINER", () => {
    expect(rows.filter((r) => r.dynamic_sql).map((r) => `${r.schema}.${r.fn}`)).toEqual([]);
  });

  it("anon n'exécute que la liste autorisée", () => {
    expect(rows.filter((r) => r.anon).map((r) => r.fn).sort()).toEqual([...ANON_ALLOWED].sort());
  });

  it("PUBLIC n'exécute que la liste autorisée", () => {
    expect(rows.filter((r) => r.public_exec).map((r) => r.fn).sort()).toEqual([...PUBLIC_ALLOWED].sort());
  });

  it("aucune fonction du schéma private n'est ouverte à anon, authenticated ou PUBLIC", () => {
    expect(rows.filter((r) => r.schema === 'private' && (r.anon || r.authenticated || r.public_exec)).map((r) => r.fn)).toEqual([]);
  });

  it("une fonction ouverte aux utilisateurs connectés contrôle l'identité (sauf exceptions justifiées)", () => {
    const unchecked = rows
      .filter((r) => (r.authenticated || r.anon) && !r.checks_identity)
      .map((r) => r.fn)
      .filter((fn) => !AUTHENTICATED_WITHOUT_IDENTITY_CHECK.includes(fn));
    expect(unchecked).toEqual([]);
  });
});
