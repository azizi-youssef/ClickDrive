import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase } from './harness';

/**
 * Matrice RBAC exécutée contre les vraies fonctions SQL (has_agency_permission / has_platform_permission) et les
 * vraies politiques RLS des migrations. Les valeurs attendues sont recopiées de ACCESS_CONTROL.md (tableau des
 * permissions), indépendamment du code testé : une divergence entre la documentation et la base fait échouer le test.
 */

const BASE_PERMISSIONS = [
  'agencies.read', 'agencies.create', 'agencies.update', 'agencies.suspend', 'agencies.delete',
  'members.read', 'members.invite', 'members.update_role', 'members.revoke',
  'vehicles.read', 'vehicles.manage', 'bookings.read', 'bookings.manage', 'customers.read', 'reports.read',
] as const;

type Permission = (typeof BASE_PERMISSIONS)[number];
type AgencyRole = 'agency_admin' | 'agency_manager' | 'agency_agent' | 'viewer';

/** ACCESS_CONTROL.md — colonnes agency_admin, agency_manager, agency_agent, viewer (au sein de leur propre agence) */
const DOCUMENTED: Record<AgencyRole, readonly Permission[]> = {
  agency_admin: [
    'agencies.read', 'agencies.update', 'members.read', 'members.invite', 'members.update_role', 'members.revoke',
    'vehicles.read', 'vehicles.manage', 'bookings.read', 'bookings.manage', 'customers.read', 'reports.read',
  ],
  agency_manager: [
    'agencies.read', 'members.read', 'members.invite',
    'vehicles.read', 'vehicles.manage', 'bookings.read', 'bookings.manage', 'customers.read', 'reports.read',
  ],
  agency_agent: ['vehicles.read', 'bookings.read', 'bookings.manage', 'customers.read'],
  viewer: ['vehicles.read', 'bookings.read'],
};

const ID = {
  admin: '00000000-0000-4000-8000-0000000000a1',
  manager: '00000000-0000-4000-8000-0000000000a2',
  agent: '00000000-0000-4000-8000-0000000000a3',
  viewer: '00000000-0000-4000-8000-0000000000a4',
  revoked: '00000000-0000-4000-8000-0000000000a5',
  adminB: '00000000-0000-4000-8000-0000000000b1',
  adminSuspended: '00000000-0000-4000-8000-0000000000c1',
  customer: '00000000-0000-4000-8000-0000000000d1',
  superAdmin: '00000000-0000-4000-8000-0000000000f1',
  legacyAdmin: '00000000-0000-4000-8000-0000000000f2',
  agencyA: '10000000-0000-4000-8000-00000000000a',
  agencyB: '10000000-0000-4000-8000-00000000000b',
  agencyS: '10000000-0000-4000-8000-00000000000c',
  vehicleA: '20000000-0000-4000-8000-00000000000a',
  vehicleB: '20000000-0000-4000-8000-00000000000b',
  bookingB: '30000000-0000-4000-8000-00000000000b',
} as const;

const AGENCY_USERS: [AgencyRole, string][] = [
  ['agency_admin', ID.admin],
  ['agency_manager', ID.manager],
  ['agency_agent', ID.agent],
  ['viewer', ID.viewer],
];

let db: PGlite;

async function seed() {
  const users: [string, string][] = [
    [ID.admin, 'admin'], [ID.manager, 'manager'], [ID.agent, 'agent'], [ID.viewer, 'viewer'], [ID.revoked, 'revoked'],
    [ID.adminB, 'adminb'], [ID.adminSuspended, 'suspended'], [ID.customer, 'customer'],
    [ID.superAdmin, 'super'], [ID.legacyAdmin, 'legacy'],
  ];
  for (const [id, name] of users) await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, `${name}@test.invalid`]);
  await db.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.superAdmin]);
  await db.query(`UPDATE public.profiles SET role = 'ADMIN' WHERE id = $1`, [ID.legacyAdmin]);

  const agency = `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                  VALUES ($1, $2, $3, '0536000000', '0661000000', $4, 'Nador', $5)`;
  await db.query(agency, [ID.agencyA, 'Agence A', 'agence-a', 'a@test.invalid', 'ACTIVE']);
  await db.query(agency, [ID.agencyB, 'Agence B', 'agence-b', 'b@test.invalid', 'ACTIVE']);
  await db.query(agency, [ID.agencyS, 'Agence S', 'agence-s', 's@test.invalid', 'SUSPENDED']);

  const member = `INSERT INTO public.agency_members (agency_id, user_id, role, status, revoked_at)
                  VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'REVOKED' THEN now() END)`;
  await db.query(member, [ID.agencyA, ID.admin, 'agency_admin', 'ACTIVE']);
  await db.query(member, [ID.agencyA, ID.manager, 'agency_manager', 'ACTIVE']);
  await db.query(member, [ID.agencyA, ID.agent, 'agency_agent', 'ACTIVE']);
  await db.query(member, [ID.agencyA, ID.viewer, 'viewer', 'ACTIVE']);
  await db.query(member, [ID.agencyA, ID.revoked, 'agency_admin', 'REVOKED']);
  await db.query(member, [ID.agencyB, ID.adminB, 'agency_admin', 'ACTIVE']);
  await db.query(member, [ID.agencyS, ID.adminSuspended, 'agency_admin', 'ACTIVE']);

  const vehicle = `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
                   VALUES ($1, $2, $3, 'Dacia', 'Logan', $4, 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`;
  await db.query(vehicle, [ID.vehicleA, ID.agencyA, 'A-1', 'logan-a']);
  await db.query(vehicle, [ID.vehicleB, ID.agencyB, 'B-1', 'logan-b']);
  await db.query(
    `INSERT INTO public.bookings (id, booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email, customer_phone,
       start_date, end_date, total_days, daily_price, total_price, deposit_amount, status)
     VALUES ($1, 'CD-2026-200002', 'CD-2026-200002', $2, $3, 'Client B', 'client.b@test.invalid', '0600000000',
       '2026-12-10', '2026-12-14', 4, 300, 1200, 3000, 'REQUESTED')`,
    [ID.bookingB, ID.vehicleB, ID.agencyB]
  );
}

const agencyPermission = (userId: string | null, agencyId: string, permission: string, role: 'authenticated' | 'anon' = 'authenticated') =>
  asRole(db, role, userId, async (tx) =>
    (await tx.query<{ ok: boolean }>(`SELECT public.has_agency_permission($1, $2) AS ok`, [agencyId, permission])).rows[0]!.ok
  );

const platformPermission = (userId: string | null, permission: string, role: 'authenticated' | 'anon' = 'authenticated') =>
  asRole(db, role, userId, async (tx) =>
    (await tx.query<{ ok: boolean }>(`SELECT public.has_platform_permission($1) AS ok`, [permission])).rows[0]!.ok
  );

beforeAll(async () => {
  const created = await createTestDatabase();
  const failed = created.migrations.find((report) => !report.ok);
  if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
  db = created.db;
  await seed();
});

afterAll(async () => {
  await db?.close();
});

describe('Matrice RBAC — rôles d’agence dans leur propre agence', () => {
  for (const [role, userId] of AGENCY_USERS) {
    it.each(BASE_PERMISSIONS)(`${role} × %s = conforme à ACCESS_CONTROL.md`, async (permission) => {
      expect(await agencyPermission(userId, ID.agencyA, permission)).toBe(DOCUMENTED[role].includes(permission));
    });
  }
});

describe('Matrice RBAC — isolation entre agences (accès direct par identifiant d’agence)', () => {
  for (const [role, userId] of AGENCY_USERS) {
    it(`${role} de l’agence A n’a aucune des 15 permissions sur l’agence B`, async () => {
      for (const permission of BASE_PERMISSIONS) {
        expect(await agencyPermission(userId, ID.agencyB, permission), permission).toBe(false);
      }
    });
  }

  it('l’administrateur de l’agence B n’a aucune permission sur l’agence A', async () => {
    for (const permission of BASE_PERMISSIONS) {
      expect(await agencyPermission(ID.adminB, ID.agencyA, permission), permission).toBe(false);
    }
  });
});

describe('Matrice RBAC — SUPER_ADMIN, rôle historique, client, anonyme, membre révoqué, agence suspendue', () => {
  const SUPER_ADMIN_PLATFORM: readonly Permission[] = BASE_PERMISSIONS;

  it.each(BASE_PERMISSIONS)('SUPER_ADMIN × %s (plateforme) = accordé', async (permission) => {
    expect(await platformPermission(ID.superAdmin, permission)).toBe(SUPER_ADMIN_PLATFORM.includes(permission));
  });

  it('SUPER_ADMIN a les permissions de gestion sur toute agence', async () => {
    for (const agency of [ID.agencyA, ID.agencyB]) {
      for (const permission of BASE_PERMISSIONS) expect(await agencyPermission(ID.superAdmin, agency, permission), permission).toBe(true);
    }
  });

  it('le rôle historique ADMIN n’obtient aucune permission, ni plateforme ni agence', async () => {
    for (const permission of BASE_PERMISSIONS) {
      expect(await platformPermission(ID.legacyAdmin, permission), permission).toBe(false);
      expect(await agencyPermission(ID.legacyAdmin, ID.agencyA, permission), permission).toBe(false);
    }
  });

  it('un CUSTOMER n’a aucune permission, ni plateforme ni agence', async () => {
    for (const permission of BASE_PERMISSIONS) {
      expect(await platformPermission(ID.customer, permission), permission).toBe(false);
      expect(await agencyPermission(ID.customer, ID.agencyA, permission), permission).toBe(false);
    }
  });

  it('un visiteur anonyme n’a aucune permission', async () => {
    for (const permission of BASE_PERMISSIONS) {
      expect(await platformPermission(null, permission, 'anon'), permission).toBe(false);
      expect(await agencyPermission(null, ID.agencyA, permission, 'anon'), permission).toBe(false);
    }
  });

  it('un administrateur d’agence n’a aucune permission plateforme', async () => {
    for (const permission of BASE_PERMISSIONS) expect(await platformPermission(ID.admin, permission), permission).toBe(false);
  });

  it('un membre révoqué perd toutes ses permissions', async () => {
    for (const permission of BASE_PERMISSIONS) expect(await agencyPermission(ID.revoked, ID.agencyA, permission), permission).toBe(false);
  });

  it('les membres d’une agence suspendue n’ont plus aucune permission', async () => {
    for (const permission of BASE_PERMISSIONS) expect(await agencyPermission(ID.adminSuspended, ID.agencyS, permission), permission).toBe(false);
  });

  it('une permission inconnue n’est jamais accordée', async () => {
    expect(await agencyPermission(ID.admin, ID.agencyA, 'agencies.everything')).toBe(false);
    expect(await platformPermission(ID.superAdmin, 'agencies.everything')).toBe(false);
  });
});

describe('Isolation par accès direct aux lignes (RLS réelle, comme PostgREST)', () => {
  it('l’administrateur de l’agence A ne lit ni les membres, ni la réservation, ni les lignes privées de l’agence B', async () => {
    const result = await asRole(db, 'authenticated', ID.admin, async (tx) => ({
      members: (await tx.query(`SELECT 1 FROM public.agency_members WHERE agency_id = $1`, [ID.agencyB])).rows.length,
      bookings: (await tx.query(`SELECT 1 FROM public.bookings WHERE id = $1`, [ID.bookingB])).rows.length,
    }));
    expect(result).toEqual({ members: 0, bookings: 0 });
  });

  it('l’administrateur de l’agence A ne peut pas créer un véhicule dans l’agence B', async () => {
    const error = await asRole(db, 'authenticated', ID.admin, async (tx) => {
      try {
        await tx.query(
          `INSERT INTO public.vehicles (agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price)
           VALUES ($1, 'X-1', 'Dacia', 'Logan', 'intrus', 2025, 'Économique', 'MANUAL', 'DIESEL', 1)`,
          [ID.agencyB]
        );
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(error).toMatch(/row-level security|permission denied/i);
  });

  const writeAttempt = (userId: string, sql: string, params: unknown[]) =>
    asRole(db, 'authenticated', userId, async (tx) => {
      try {
        await tx.query(sql, params);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    });

  // Les écritures de flotte passent exclusivement par le BFF (clé service après contrôle de vehicles.manage) :
  // aucun rôle connecté, même administrateur de la bonne agence, ne peut écrire directement dans la table.
  it.each([
    ['agency_admin (autre agence)', ID.admin, ID.vehicleB],
    ['agency_admin (sa propre agence)', ID.admin, ID.vehicleA],
    ['agency_manager (sa propre agence)', ID.manager, ID.vehicleA],
    ['agency_agent (sa propre agence)', ID.agent, ID.vehicleA],
    ['viewer (sa propre agence)', ID.viewer, ID.vehicleA],
    ['customer', ID.customer, ID.vehicleA],
  ])('%s : modification directe d’un véhicule refusée par la base', async (_label, userId, vehicleId) => {
    expect(await writeAttempt(userId, `UPDATE public.vehicles SET daily_price = 1 WHERE id = $1`, [vehicleId])).toMatch(/permission denied/i);
    expect(await writeAttempt(userId, `DELETE FROM public.vehicles WHERE id = $1`, [vehicleId])).toMatch(/permission denied/i);
  });

  it('la réservation de l’agence B n’est modifiable par aucun membre de l’agence A', async () => {
    expect(await writeAttempt(ID.admin, `UPDATE public.bookings SET status = 'CANCELLED' WHERE id = $1`, [ID.bookingB])).toMatch(/permission denied/i);
  });

  it('un client ne lit aucun membre d’agence', async () => {
    const rows = await asRole(db, 'authenticated', ID.customer, async (tx) => (await tx.query(`SELECT 1 FROM public.agency_members`)).rows.length);
    expect(rows).toBe(0);
  });

  it('un client ne peut pas s’attribuer un rôle d’agence', async () => {
    const error = await asRole(db, 'authenticated', ID.customer, async (tx) => {
      try {
        await tx.query(`INSERT INTO public.agency_members (agency_id, user_id, role, status) VALUES ($1, $2, 'agency_admin', 'ACTIVE')`, [ID.agencyA, ID.customer]);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(error).toMatch(/row-level security|permission denied/i);
  });

  it('un client ne peut pas s’élever en SUPER_ADMIN via son profil', async () => {
    const outcome = await asRole(db, 'authenticated', ID.customer, async (tx) => {
      try {
        const res = await tx.query(`UPDATE public.profiles SET role = 'SUPER_ADMIN' WHERE id = $1`, [ID.customer]);
        return { error: null, touched: res.affectedRows };
      } catch (e) {
        return { error: (e as Error).message, touched: 0 };
      }
    });
    const role = (await db.query<{ role: string }>(`SELECT role FROM public.profiles WHERE id = $1`, [ID.customer])).rows[0]!.role;
    expect(role).toBe('CUSTOMER');
    expect(outcome.error !== null || outcome.touched === 0 || role === 'CUSTOMER').toBe(true);
  });
});
