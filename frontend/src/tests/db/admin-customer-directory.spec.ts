import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createTestDatabase } from './harness';

/**
 * Annuaire clients de l'administration : agrégation, recherche, pays, indicateurs et pagination faits en base
 * (migration 20261211000100), avec les mêmes règles de regroupement que l'ancienne route (e-mail, sinon
 * téléphone, sinon CIN, sinon identifiant de réservation).
 */

const AGENCY = '10000000-0000-4000-8000-00000000000a';
const VEHICLE = '20000000-0000-4000-8000-00000000000a';

type Row = { name: string; email: string | null; phone: string | null; cin?: string | null; country?: string; price: number; created: string; status?: string };
let seq = 0;
async function addBooking(db: PGlite, row: Row) {
  seq += 1;
  const ref = `CD-2026-${400000 + seq}`;
  await db.query(
    `INSERT INTO public.bookings (booking_ref, reference, vehicle_id, agency_id, customer_name, customer_email, customer_phone, cin, customer_country,
       start_date, end_date, total_days, daily_price, total_price, deposit_amount, status, created_at)
     VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, '2027-01-10', '2027-01-12', 2, 100, $9, 0, $10, $11)`,
    [ref, VEHICLE, AGENCY, row.name, row.email, row.phone, row.cin ?? null, row.country ?? null, row.price, row.status ?? 'REQUESTED', row.created]
  );
  return ref;
}

interface DirectoryRow {
  id: string;
  name: string;
  lastBookingDate: string;
  bookings: Array<Record<string, unknown>>;
  [key: string]: unknown;
}
interface DirectoryResult {
  total: number;
  customers: DirectoryRow[];
  kpis: Record<string, number>;
}

const directory = async (db: PGlite, search = '', country = 'ALL', limit = 50, offset = 0) =>
  (await db.query<{ r: DirectoryResult }>(`SELECT public.admin_customer_directory($1, $2, $3, $4) AS r`, [search, country, limit, offset])).rows[0]!.r;

let db: PGlite;

beforeAll(async () => {
  const created = await createTestDatabase();
  const failed = created.migrations.find((report) => !report.ok);
  if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
  db = created.db;
  await db.query(
    `INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status) VALUES ($1, 'Agence A', 'agence-a', '05', '06', 'a@test.invalid', 'Nador', 'ACTIVE')`,
    [AGENCY]
  );
  await db.query(
    `INSERT INTO public.vehicles (id, agency_id, unit_number, brand, model, slug, year, category, transmission, fuel, daily_price, published)
     VALUES ($1, $2, 'A-1', 'Dacia', 'Logan', 'logan-a', 2025, 'Économique', 'MANUAL', 'DIESEL', 100, true)`,
    [VEHICLE, AGENCY]
  );
  // Sara : 3 réservations, e-mail en casse différente → un seul client
  await addBooking(db, { name: 'Sara Alami', email: 'Sara@Test.invalid', phone: '0611111111', country: 'France', price: 300, created: '2026-12-01T10:00:00Z' });
  await addBooking(db, { name: 'Sara A.', email: ' sara@test.invalid ', phone: '0611111111', country: 'France', price: 200, created: '2026-12-03T10:00:00Z', status: 'COMPLETED' });
  await addBooking(db, { name: 'Sara Alami', email: 'sara@test.invalid', phone: '0611111111', country: 'France', price: 100, created: '2026-12-05T10:00:00Z', status: 'CONFIRMED' });
  // Omar : pas d'e-mail, regroupé par téléphone
  await addBooking(db, { name: 'Omar B', email: '', phone: '0622222222', price: 150, created: '2026-12-04T10:00:00Z' });
  await addBooking(db, { name: 'Omar B', email: '', phone: '0622222222', price: 50, created: '2026-12-02T10:00:00Z' });
  // Lina : ni e-mail ni téléphone → CIN
  await addBooking(db, { name: 'Lina C', email: '', phone: '', cin: 'AB123456', price: 80, created: '2026-12-06T10:00:00Z', country: 'Espagne' });
  // Anonyme : rien → identifiant de réservation, un client par réservation
  await addBooking(db, { name: '', email: '', phone: '', price: 10, created: '2026-12-07T10:00:00Z' });
  await addBooking(db, { name: '', email: '', phone: '', price: 20, created: '2026-12-08T10:00:00Z' });
});

afterAll(async () => {
  await db?.close();
});

describe('admin_customer_directory', () => {
  it('regroupe les réservations par client selon e-mail (insensible à la casse), téléphone, CIN, puis identifiant', async () => {
    const result = await directory(db);
    expect(result.total).toBe(5); // Sara, Omar, Lina, 2 anonymes
    const sara = result.customers.find((c) => c.name === 'Sara Alami');
    expect(sara).toMatchObject({ bookingCount: 3, totalSpent: 600, country: 'France', lastStatus: 'CONFIRMED', phone: '0611111111' });
    const omar = result.customers.find((c) => c.name === 'Omar B');
    expect(omar).toMatchObject({ bookingCount: 2, totalSpent: 200, email: '—', country: 'Maroc' });
    const lina = result.customers.find((c) => c.name === 'Lina C');
    expect(lina).toMatchObject({ bookingCount: 1, cin: 'AB123456', phone: '—' });
    expect(result.customers.filter((c) => c.name === 'Client')).toHaveLength(2);
  });

  it('trie les clients par dernière réservation décroissante et joint le véhicule', async () => {
    const result = await directory(db);
    expect(result.customers.map((c) => c.lastBookingDate.slice(0, 10))).toEqual([
      '2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04',
    ]);
    expect(result.customers[3].bookings[0]).toMatchObject({ vehicleName: 'Dacia Logan', status: 'CONFIRMED', totalPrice: 100 });
    expect(result.customers[3].bookings).toHaveLength(3);
  });

  it('calcule les indicateurs sur tous les clients, indépendamment de la recherche et de la page', async () => {
    const all = (await directory(db)).kpis;
    expect(all).toMatchObject({ totalCustomers: 5, repeatCustomers: 2, repeatRate: 40, totalVolume: 910, averageSpendPerCustomer: 182 });
    const searched = await directory(db, 'sara', 'ALL', 1, 0);
    expect(searched.kpis).toEqual(all);
    expect(searched.total).toBe(1);
  });

  it('recherche par nom, e-mail, téléphone et CIN, sans tenir compte de la casse', async () => {
    expect((await directory(db, 'SARA@TEST')).total).toBe(1);
    expect((await directory(db, 'omar')).total).toBe(1);
    expect((await directory(db, '0622')).total).toBe(1);
    expect((await directory(db, 'ab1234')).total).toBe(1);
    expect((await directory(db, 'introuvable')).customers).toEqual([]);
  });

  it('filtre par pays', async () => {
    expect((await directory(db, '', 'france')).total).toBe(1);
    expect((await directory(db, '', 'Espagne')).total).toBe(1);
    expect((await directory(db, '', 'Maroc')).total).toBe(3);
  });

  it('pagine sans doublon ni oubli et plafonne la taille de page', async () => {
    const first = await directory(db, '', 'ALL', 2, 0);
    const second = await directory(db, '', 'ALL', 2, 2);
    const third = await directory(db, '', 'ALL', 2, 4);
    const ids = [...first.customers, ...second.customers, ...third.customers].map((c) => c.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect((await directory(db, '', 'ALL', 2, 100)).customers).toEqual([]);
    expect((await directory(db, '', 'ALL', 100000, 0)).customers).toHaveLength(5); // plafonné à 200, ici 5 clients
    expect((await directory(db, '', 'ALL', -5, -5)).customers).toHaveLength(1); // bornes minimales : 1 ligne, décalage 0
  });

  it('une recherche avec des caractères spéciaux n’est jamais interprétée comme du SQL', async () => {
    expect((await directory(db, `'; DROP TABLE public.bookings; --`)).customers).toEqual([]);
    expect((await db.query(`SELECT count(*)::int AS c FROM public.bookings`)).rows[0]).toEqual({ c: 8 });
  });

  it('est réservée au service_role : anon et authenticated sont refusés', async () => {
    for (const role of ['anon', 'authenticated'] as const) {
      const error = await asRole(db, role, role === 'anon' ? null : '00000000-0000-4000-8000-0000000000aa', async (tx) => {
        try {
          await tx.query(`SELECT public.admin_customer_directory('', 'ALL', 10, 0)`);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      });
      expect(error, role).toMatch(/permission denied/i);
    }
    const ok = await asRole(db, 'service_role', null, async (tx) => (await tx.query(`SELECT public.admin_customer_directory('', 'ALL', 1, 0) AS r`)).rows.length);
    expect(ok).toBe(1);
  });
});
