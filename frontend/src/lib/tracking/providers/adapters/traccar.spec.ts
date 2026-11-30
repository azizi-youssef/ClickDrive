import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { KNOTS_TO_KMH, toIsoDate, traccarAdapter as adapter } from './traccar';
import { processTrackingWebhook, type WebhookDeps } from '../../webhook';

vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: async () => null,
  checkRateLimit: () => ({ ok: true }),
  clientIpFromRequest: () => '203.0.113.7',
}));
vi.mock('@/lib/supabase/privileged', () => ({ requireServiceRoleClient: async () => ({}) }));

const SECRET = 'secret-traccar-de-test-0123456789abcdef-xyz';
const OLD_SECRET = 'ancien-secret-traccar-0123456789abcdef-abc';
const NOW = new Date('2026-11-14T10:00:00.000Z');

/**
 * Charge utile au format du code source de Traccar (PositionForwarderJson : {"position": …, "device": …}, une position par
 * requête). Les champs personnels (adresse, nom, téléphone, contact) y figurent pour vérifier qu'ils ne sont jamais repris.
 */
const delivery = (position: Record<string, unknown> = {}, device: Record<string, unknown> = {}) => ({
  position: {
    id: 1234,
    deviceId: 7,
    protocol: 'teltonika',
    serverTime: '2026-11-14T10:00:05.000+00:00',
    deviceTime: '2026-11-14T09:59:58.000+00:00',
    fixTime: '2026-11-14T09:59:58.000+00:00',
    valid: true,
    latitude: 35.1688,
    longitude: -2.9335,
    altitude: 12.5,
    speed: 21.6, // nœuds
    course: 90,
    address: 'Rue Hassan II, Nador',
    accuracy: 5,
    network: { radioType: 'gsm' },
    geofenceIds: [],
    attributes: { ignition: true, sat: 9, odometer: 15_230_400, power: 12.6, batteryLevel: 80, totalDistance: 123_456, motion: true },
    ...position,
  },
  device: {
    id: 7,
    name: 'Clio 5 de Karim',
    uniqueId: '865432109876543',
    status: 'online',
    positionId: 1234,
    phone: '+212600000000',
    model: 'FMB120',
    contact: 'Karim B.',
    category: null,
    disabled: false,
    attributes: { agency_id: '10000000-0000-4000-8000-00000000000b' },
    ...device,
  },
});

const parse = (body: unknown) => adapter.parseDelivery(typeof body === 'string' ? body : JSON.stringify(body));
const only = (body: unknown) => {
  const outcome = parse(body);
  if (!outcome.ok) throw new Error(`attendu : ok, reçu ${outcome.reason}`);
  return outcome;
};

describe('traccar — authentification (forward.header : Authorization: Bearer)', () => {
  const verify = (authorization: string | null, secrets: string[] = [SECRET]) =>
    adapter.verifyRequest({ rawBody: '{}', headers: new Headers(authorization === null ? {} : { authorization }), now: NOW, secrets });

  it('jeton valide accepté (schéma insensible à la casse)', () => {
    expect(verify(`Bearer ${SECRET}`)).toEqual({ ok: true });
    expect(verify(`bearer ${SECRET}`)).toEqual({ ok: true });
    expect(verify(`  Bearer   ${SECRET}  `)).toEqual({ ok: true });
  });

  it('en-tête absent, d’un autre schéma ou vide : refusé', () => {
    expect(verify(null)).toEqual({ ok: false, reason: 'missing_signature' });
    expect(verify(`Basic ${SECRET}`)).toEqual({ ok: false, reason: 'malformed_signature' });
    expect(verify('Bearer')).toEqual({ ok: false, reason: 'malformed_signature' });
    expect(verify(SECRET)).toEqual({ ok: false, reason: 'malformed_signature' });
  });

  it('mauvais jeton refusé, quelle que soit sa longueur (aucune erreur de comparaison)', () => {
    expect(verify('Bearer faux')).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(verify(`Bearer ${SECRET}x`)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(verify(`Bearer ${SECRET.slice(0, -1)}`)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(verify(`Bearer ${'a'.repeat(5000)}`)).toEqual({ ok: false, reason: 'invalid_signature' });
  });

  it('rotation : l’ancien et le nouveau secret sont acceptés', () => {
    expect(verify(`Bearer ${OLD_SECRET}`, [SECRET, OLD_SECRET])).toEqual({ ok: true });
    expect(verify(`Bearer ${SECRET}`, [SECRET, OLD_SECRET])).toEqual({ ok: true });
    expect(verify(`Bearer ${OLD_SECRET}`, [SECRET])).toEqual({ ok: false, reason: 'invalid_signature' });
  });
});

describe('traccar — dates', () => {
  it('ISO 8601 avec Z ou décalage (avec ou sans deux-points), horodatage en millisecondes', () => {
    const expected = '2026-11-14T09:59:58.000Z';
    expect(toIsoDate('2026-11-14T09:59:58.000+00:00')).toBe(expected);
    expect(toIsoDate('2026-11-14T09:59:58Z')).toBe(expected);
    expect(toIsoDate('2026-11-14T09:59:58.000+0000')).toBe(expected);
    expect(toIsoDate('2026-11-14T10:59:58.000+01:00')).toBe(expected);
    expect(toIsoDate('2026-11-14T04:59:58-05')).toBe(expected);
    expect(toIsoDate(Date.parse('2026-11-14T09:59:58Z'))).toBe(expected);
  });

  it('formats ambigus ou illisibles refusés', () => {
    for (const value of ['hier', '2026-11-14', '2026-11-14 09:59:58', '2026-11-14T09:59:58', '14/11/2026', 1_794_000_000, Number.NaN, null, undefined, {}]) {
      expect(toIsoDate(value)).toBeNull();
    }
  });
});

describe('traccar — normalisation d’une position', () => {
  it('position valide : appareil = uniqueId, unités converties, aucune donnée personnelle reprise', () => {
    const outcome = only(delivery());
    expect(outcome.rejected).toEqual([]);
    expect(outcome.events).toHaveLength(1);
    expect(outcome.events[0]).toEqual({
      externalDeviceId: '865432109876543',
      event: {
        recorded_at: '2026-11-14T09:59:58.000Z',
        latitude: 35.1688,
        longitude: -2.9335,
        speed_kmh: 40, // 21,6 nœuds
        heading_deg: 90,
        altitude_m: 12.5,
        accuracy_m: 5,
        satellites: 9,
        ignition: true,
        odometer_km: 15_230.4, // mètres → km
        battery_v: 12.6,
        metadata: { protocol: 'teltonika' },
      },
    });
    expect(21.6 * KNOTS_TO_KMH).toBeCloseTo(40.0032, 4);
  });

  it('adresse, nom, téléphone, contact, identifiants Traccar, agency_id et totalDistance ne sont jamais transmis', () => {
    const forwarded = JSON.stringify(only(delivery()).events[0]);
    expect(forwarded).not.toMatch(/Hassan|Karim|Clio|212600|FMB120|agency|10000000|1234|totalDistance|123456|batteryLevel|"id"|deviceId|event_id/);
  });

  it('pas d’event_id : la base déduplique par (horodatage, coordonnées), ce qui rend sûres les nouvelles tentatives de Traccar', () => {
    const event = only(delivery({ id: 99 })).events[0]!.event;
    expect(event).not.toHaveProperty('event_id');
    expect(only(delivery({ id: 100 })).events[0]!.event).toEqual(event);
  });

  it('l’heure retenue est celle du fix GPS (fixTime), pas celle du serveur ni de l’appareil', () => {
    const event = only(delivery({ fixTime: '2026-11-14T09:00:00.000+00:00', deviceTime: '2026-11-14T09:59:00.000+00:00' })).events[0]!.event;
    expect(event.recorded_at).toBe('2026-11-14T09:00:00.000Z');
  });

  it('valeurs facultatives absentes ou aberrantes : ignorées, la position reste acceptée', () => {
    const event = only(
      delivery({
        speed: 300, // 555 km/h : aberrant
        course: 360,
        altitude: 9_999_999,
        accuracy: 0, // Traccar : 0 = inconnue
        attributes: { sat: 7.5, power: 240, ignition: 'oui', odometer: -5 },
      })
    ).events[0]!.event;
    expect(event).toEqual({
      recorded_at: '2026-11-14T09:59:58.000Z',
      latitude: 35.1688,
      longitude: -2.9335,
      heading_deg: 0,
      metadata: { protocol: 'teltonika' },
    });
  });

  it('cap normalisé dans [0, 360[', () => {
    expect(only(delivery({ course: -90 })).events[0]!.event.heading_deg).toBe(270);
    expect(only(delivery({ course: 450 })).events[0]!.event.heading_deg).toBe(90);
  });

  it('sans attributs : position seule', () => {
    const event = only(delivery({ attributes: undefined, speed: undefined, course: undefined, altitude: undefined, accuracy: undefined })).events[0]!.event;
    expect(event).toEqual({ recorded_at: '2026-11-14T09:59:58.000Z', latitude: 35.1688, longitude: -2.9335, metadata: { protocol: 'teltonika' } });
  });

  it('odomètre : seul l’attribut « odometer » du boîtier compte (totalDistance est calculé par Traccar)', () => {
    expect(only(delivery({ attributes: { totalDistance: 5000 } })).events[0]!.event).not.toHaveProperty('odometer_km');
    expect(only(delivery({ attributes: { odometer: 2_500 } })).events[0]!.event.odometer_km).toBe(2.5);
  });
});

describe('traccar — fix invalide et alarmes', () => {
  it('fix GPS invalide : position ignorée, ni erreur ni rejet', () => {
    expect(only(delivery({ valid: false, latitude: 0, longitude: 0 }))).toEqual({ ok: true, events: [], rejected: [] });
  });

  it('coupure d’alimentation : alerte « débranché », puis rétablissement explicite', () => {
    const cut = only(delivery({ attributes: { alarm: 'powerCut' } })).events[0]!.event;
    expect(cut.power_disconnected).toBe(true);
    expect(cut.metadata).toMatchObject({ alarm: 'powerCut' });
    const restored = only(delivery({ attributes: { alarm: 'powerRestored' } })).events[0]!.event;
    expect(restored.power_disconnected).toBe(false);
    // Plusieurs alarmes dans la même position
    expect(only(delivery({ attributes: { alarm: 'general, powerCut' } })).events[0]!.event.power_disconnected).toBe(true);
  });

  it('coupure signalée sans fix GPS : événement matériel sans position (aucune coordonnée inventée)', () => {
    const outcome = only(delivery({ valid: false, latitude: 0, longitude: 0, speed: 0, attributes: { alarm: 'powerCut' } }));
    expect(outcome.events).toHaveLength(1);
    expect(outcome.events[0]!.event).toEqual({
      recorded_at: '2026-11-14T09:59:58.000Z',
      power_disconnected: true,
      metadata: { protocol: 'teltonika', alarm: 'powerCut' },
    });
  });

  it('sabotage et autres alarmes : jamais converties en alerte (Traccar ne signale pas la fin), gardées dans les métadonnées', () => {
    for (const alarm of ['tampering', 'removing', 'gpsAntennaCut', 'sos', 'vibration', 'powerOff', 'lowBattery']) {
      const event = only(delivery({ attributes: { alarm } })).events[0]!.event;
      expect(event).not.toHaveProperty('tamper');
      expect(event).not.toHaveProperty('power_disconnected');
      expect(event.metadata).toMatchObject({ alarm });
    }
  });

  it('capacités annoncées : pas de sabotage (non converti)', () => {
    expect(adapter.capabilities).toMatchObject({ tamper: false, powerStatus: true, ignition: true, odometer: true });
  });
});

describe('traccar — charges utiles invalides', () => {
  it('JSON illisible ou enveloppe inattendue', () => {
    expect(parse('{pas du json')).toEqual({ ok: false, reason: 'invalid_json' });
    expect(parse('[]')).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse('null')).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse({ position: { latitude: 1 } })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse({ device: { uniqueId: 'x' } })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse({ position: [], device: { uniqueId: 'x' } })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse(delivery({}, { uniqueId: undefined }))).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse(delivery({}, { uniqueId: '   ' }))).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(parse(delivery({}, { uniqueId: 42 }))).toEqual({ ok: false, reason: 'invalid_envelope' });
  });

  it('position invalide : rejetée (comptabilisée), jamais enregistrée', () => {
    const rejected = [{ index: 0, reason: 'invalid_event' }];
    for (const position of [
      { latitude: 95 },
      { longitude: -200 },
      { latitude: 0, longitude: 0 }, // « Null Island » : valeur de repli des boîtiers sans fix
      { latitude: undefined },
      { longitude: 'beaucoup' },
      { fixTime: undefined },
      { fixTime: 'hier' },
      { fixTime: 1_794_000_000 },
    ]) {
      expect(only(delivery(position))).toEqual({ ok: true, events: [], rejected });
    }
    // Identifiant d'appareil hors format (espaces, caractères interdits)
    expect(only(delivery({}, { uniqueId: 'avec espace' }))).toEqual({ ok: true, events: [], rejected });
    expect(only(delivery({}, { uniqueId: '../etc' }))).toEqual({ ok: true, events: [], rejected });
  });
});

describe('traccar — de bout en bout dans le pipeline du webhook', () => {
  const makeDeps = (overrides: Partial<WebhookDeps> = {}) => {
    const ingest = vi.fn<WebhookDeps['ingest']>(async () => ({ status: 'accepted', quality: 'OK', late: false }));
    const recordFailure = vi.fn<WebhookDeps['recordFailure']>(async () => undefined);
    const deps: WebhookDeps = {
      now: () => NOW,
      env: { TRACKING_WEBHOOK_SECRET_TRACCAR: SECRET },
      rateLimit: async () => ({ ok: true }),
      ingest,
      recordFailure,
      ...overrides,
    };
    return { deps, ingest, recordFailure };
  };
  const request = (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${SECRET}` }) =>
    new NextRequest('https://clickdrive.ma/api/webhooks/tracking/traccar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('livraison de Traccar acceptée : appareil et événement normalisé transmis à la base', async () => {
    const { deps, ingest } = makeDeps();
    const response = await processTrackingWebhook(request(delivery()), 'traccar', deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, received: 1, accepted: 1, rejected: 0 });
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest).toHaveBeenCalledWith('traccar', '865432109876543', expect.objectContaining({ latitude: 35.1688, speed_kmh: 40 }));
  });

  it('jeton absent, faux ou d’un autre fournisseur : 401, rien n’est lu', async () => {
    const { deps, ingest } = makeDeps();
    expect((await processTrackingWebhook(request(delivery(), {}), 'traccar', deps)).status).toBe(401);
    expect((await processTrackingWebhook(request(delivery(), { Authorization: 'Bearer faux' }), 'traccar', deps)).status).toBe(401);
    expect((await processTrackingWebhook(request(delivery(), { 'X-ClickDrive-Signature': 't=1,v1=abc' }), 'traccar', deps)).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('secret non configuré (ou trop court) : 503, jamais d’acceptation sans authentification', async () => {
    const { deps, ingest } = makeDeps({ env: {} });
    expect((await processTrackingWebhook(request(delivery()), 'traccar', deps)).status).toBe(503);
    const short = makeDeps({ env: { TRACKING_WEBHOOK_SECRET_TRACCAR: 'court' } });
    expect((await processTrackingWebhook(request(delivery(), { Authorization: 'Bearer court' }), 'traccar', short.deps)).status).toBe(503);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('fix invalide : 200 sans rien enregistrer ni comptabiliser en échec', async () => {
    const { deps, ingest, recordFailure } = makeDeps();
    const response = await processTrackingWebhook(request(delivery({ valid: false })), 'traccar', deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, received: 0, accepted: 0, rejected: 0 });
    expect(ingest).not.toHaveBeenCalled();
    expect(recordFailure).not.toHaveBeenCalled();
  });

  it('appareil inconnu : comptabilisé pour le monitoring, réponse sans coordonnée ni identifiant d’agence', async () => {
    const { deps, recordFailure } = makeDeps({ ingest: async () => ({ status: 'unknown_device' }) });
    const response = await processTrackingWebhook(request(delivery()), 'traccar', deps);
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).toContain('"unknown_device":1');
    expect(text).not.toMatch(/35\.1688|-2\.9335|agency|vehicle_id/);
    expect(recordFailure).toHaveBeenCalledWith('traccar', 'unknown_device', '865432109876543');
  });

  it('Traccar rejoue la même position (nouvelle tentative) : doublon sans effet', async () => {
    const duplicate = vi.fn<WebhookDeps['ingest']>(async () => ({ status: 'duplicate' }));
    const { deps } = makeDeps({ ingest: duplicate });
    const response = await processTrackingWebhook(request(delivery()), 'traccar', deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: 1, duplicate: 1, accepted: 0 });
    expect(duplicate).toHaveBeenCalledTimes(1);
  });

  it('Content-Type autre que JSON : 415', async () => {
    const { deps } = makeDeps();
    const response = await processTrackingWebhook(
      new NextRequest('https://clickdrive.ma/api/webhooks/tracking/traccar', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${SECRET}` },
        body: '{}',
      }),
      'traccar',
      deps
    );
    expect(response.status).toBe(415);
  });
});
