import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { traccarAdapter } from '@/lib/tracking/providers/adapters/traccar';
import { asRole, createTestDatabase } from './harness';

/**
 * Adaptateur Traccar → fonction SQL réelle tracking_ingest_event (migrations du dépôt, PGlite) : ce que l'adaptateur
 * produit est bien accepté, stocké et traité (position, doublon, coupure d'alimentation, alarmes non converties).
 * Limite assumée : charges utiles construites d'après le code source de Traccar, pas capturées sur du matériel.
 */

const AGENCY = '10000000-0000-4000-8000-00000000000a';
const VEHICLE = '20000000-0000-4000-8000-0000000000a1';
const DEVICE = '865432109876543';

type Row = Record<string, unknown>;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Livraison au format du transfert JSON de Traccar (une position par requête) */
const delivery = (fixTime: string, position: Record<string, unknown> = {}) => ({
  position: {
    protocol: 'teltonika',
    fixTime,
    valid: true,
    latitude: 35.1688,
    longitude: -2.9335,
    altitude: 12.5,
    speed: 21.6,
    course: 90,
    accuracy: 5,
    attributes: { ignition: true, sat: 9, odometer: 15_230_400, power: 12.6 },
    ...position,
  },
  device: { uniqueId: DEVICE, name: 'Clio 5 de Karim', phone: '+212600000000' },
});

/** Passe la livraison par l'adaptateur puis par la fonction SQL, comme le fait le webhook */
async function deliver(tx: Transaction, body: unknown): Promise<Row | null> {
  const outcome = traccarAdapter.parseDelivery(JSON.stringify(body));
  if (!outcome.ok) throw new Error(`enveloppe refusée : ${outcome.reason}`);
  if (outcome.events.length === 0) return null;
  const { externalDeviceId, event } = outcome.events[0]!;
  const { rows } = await tx.query<{ r: Row }>(`SELECT public.tracking_ingest_event('traccar', $1, $2::jsonb) AS r`, [externalDeviceId, JSON.stringify(event)]);
  return rows[0]!.r;
}

describe('Traccar → ingestion SQL', () => {
  let db: PGlite;

  beforeAll(async () => {
    const created = await createTestDatabase();
    const failed = created.migrations.find((report) => !report.ok);
    if (failed) throw new Error(`Migration en échec : ${failed.file} — ${failed.error}`);
    db = created.db;
    await db.query(`INSERT INTO public.agencies (id, name, slug, phone, whatsapp, email, address, status)
                    VALUES ($1, 'Agence A', 'agence-a-traccar', '0536000000', '0661000000', 'a-traccar@test.invalid', 'Nador', 'ACTIVE')`, [AGENCY]);
    await db.query(`INSERT INTO public.vehicles (id, agency_id, unit_number, license_plate, brand, model, slug, year, category, transmission, fuel, daily_price, published)
                    VALUES ($1, $2, 'A-1', '11111-A-50', 'Renault', 'Clio', 'clio-traccar-a1', 2025, 'Économique', 'MANUAL', 'DIESEL', 300, true)`, [VEHICLE, AGENCY]);
  });

  afterAll(async () => {
    await db?.close();
  });

  afterEach(async () => {
    await db.exec(`DELETE FROM public.vehicle_trips; DELETE FROM public.tracking_alerts; DELETE FROM public.vehicle_trackers;`);
  });

  async function registerTracker() {
    await db.query(
      `INSERT INTO public.vehicle_trackers (agency_id, vehicle_id, provider, external_device_id, status) VALUES ($1, $2, 'traccar', $3, 'ACTIVE')`,
      [AGENCY, VEHICLE, DEVICE]
    );
  }
  // asRole annule la transaction à la fin : appels et vérifications se font donc dans la même transaction
  const service = <T>(fn: (tx: Transaction) => Promise<T>) => asRole(db, 'service_role', null, fn);
  const one = async (tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<Row>(sql, params)).rows[0];

  it('position complète : acceptée, stockée avec les bonnes unités, fonctions constatées sans sabotage', async () => {
    await registerTracker();
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(1)))).toMatchObject({ status: 'accepted', quality: 'OK', late: false });

      const location = await one(tx, `SELECT * FROM public.vehicle_locations WHERE vehicle_id = $1`, [VEHICLE]);
      expect(location).toMatchObject({ latitude: 35.1688, longitude: -2.9335, speed_kmh: 40, heading_deg: 90, satellites: 9, ignition: true, quality: 'OK' });
      expect(Number(location!.odometer_km)).toBeCloseTo(15_230.4, 3);
      expect(Number(location!.battery_v)).toBeCloseTo(12.6, 3);
      expect(location!.metadata).toEqual({ protocol: 'teltonika' });
      // Les données personnelles de Traccar ne sont nulle part dans la position enregistrée
      expect(JSON.stringify(location)).not.toMatch(/Karim|212600|Clio/);

      expect(await one(tx, `SELECT speed_kmh, movement_state FROM public.vehicle_tracking_latest WHERE vehicle_id = $1`, [VEHICLE])).toMatchObject({ speed_kmh: 40, movement_state: 'MOVING' });
      const tracker = await one(tx, `SELECT status, capabilities FROM public.vehicle_trackers WHERE external_device_id = $1`, [DEVICE]);
      expect(tracker!.status).toBe('ACTIVE');
      expect(tracker!.capabilities).toEqual({ ignition: true, odometer: true });
    });
  });

  it('nouvelle tentative de Traccar (même position) : doublon, une seule ligne', async () => {
    await registerTracker();
    await service(async (tx) => {
      const fix = minutesAgo(2);
      expect(await deliver(tx, delivery(fix))).toMatchObject({ status: 'accepted' });
      expect(await deliver(tx, delivery(fix))).toMatchObject({ status: 'duplicate' });
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.vehicle_locations WHERE vehicle_id = $1`, [VEHICLE]))!.n).toBe(1);
    });
  });

  it('appareil non enregistré : « unknown_device », rien n’est écrit', async () => {
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(1)))).toEqual({ status: 'unknown_device' });
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.vehicle_locations`))!.n).toBe(0);
    });
  });

  it('fix GPS invalide : rien à envoyer à la base', async () => {
    await registerTracker();
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(1), { valid: false, latitude: 0, longitude: 0 }))).toBeNull();
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.vehicle_locations`))!.n).toBe(0);
    });
  });

  it('coupure d’alimentation (powerCut) : alerte « débranché » ; rétablissement (powerRestored) : alerte résolue', async () => {
    await registerTracker();
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(10)))).toMatchObject({ status: 'accepted' });

      expect(await deliver(tx, delivery(minutesAgo(5), { attributes: { alarm: 'powerCut', power: 0.1 } }))).toMatchObject({ status: 'accepted' });
      expect(await one(tx, `SELECT type, severity, resolved_at FROM public.tracking_alerts WHERE vehicle_id = $1`, [VEHICLE])).toMatchObject({
        type: 'TRACKER_DISCONNECTED',
        severity: 'CRITICAL',
        resolved_at: null,
      });
      expect((await one(tx, `SELECT capabilities FROM public.vehicle_trackers WHERE external_device_id = $1`, [DEVICE]))!.capabilities).toMatchObject({ power: true });

      expect(await deliver(tx, delivery(minutesAgo(2), { attributes: { alarm: 'powerRestored', power: 12.4 } }))).toMatchObject({ status: 'accepted' });
      expect((await one(tx, `SELECT resolved_at FROM public.tracking_alerts WHERE vehicle_id = $1`, [VEHICLE]))!.resolved_at).not.toBeNull();
    });
  });

  it('coupure signalée sans fix GPS : acceptée sans position (aucune coordonnée inventée), alerte créée', async () => {
    await registerTracker();
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(10)))).toMatchObject({ status: 'accepted' });
      const result = await deliver(tx, delivery(minutesAgo(4), { valid: false, latitude: 0, longitude: 0, speed: 0, attributes: { alarm: 'powerCut' } }));
      expect(result).toMatchObject({ status: 'accepted' });
      expect(result!.quality ?? null).toBeNull();
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.vehicle_locations WHERE vehicle_id = $1`, [VEHICLE]))!.n).toBe(1);
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.tracking_alerts WHERE type = 'TRACKER_DISCONNECTED'`))!.n).toBe(1);
    });
  });

  it('sabotage et autres alarmes : aucune alerte (non converties), alarme gardée dans les métadonnées de la position', async () => {
    await registerTracker();
    await service(async (tx) => {
      expect(await deliver(tx, delivery(minutesAgo(3), { attributes: { alarm: 'tampering' } }))).toMatchObject({ status: 'accepted' });
      expect((await one(tx, `SELECT count(*)::int AS n FROM public.tracking_alerts WHERE type IN ('TRACKER_TAMPER', 'TRACKER_DISCONNECTED')`))!.n).toBe(0);
      expect((await one(tx, `SELECT metadata FROM public.vehicle_locations WHERE vehicle_id = $1`, [VEHICLE]))!.metadata).toEqual({ protocol: 'teltonika', alarm: 'tampering' });
      expect((await one(tx, `SELECT capabilities FROM public.vehicle_trackers WHERE external_device_id = $1`, [DEVICE]))!.capabilities).not.toHaveProperty('tamper');
    });
  });
});
