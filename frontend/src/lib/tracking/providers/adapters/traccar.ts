import { createHash, timingSafeEqual } from 'node:crypto';
import { gatewayEventSchema, toIngestPayload } from '../../schemas';
import type {
  ParseOutcome,
  TrackingProviderAdapter,
  VerificationInput,
  VerificationResult,
} from '../provider.interface';

/**
 * Adaptateur « Traccar » — livraison JSON d'un serveur Traccar (https://www.traccar.org).
 *
 * SOURCES (code source officiel, branche master, relu le 30/11/2026 ; la documentation en ligne ne détaille
 * ni le corps JSON ni le modèle de position) :
 *   - org/traccar/forward/PositionForwarderJson : requête POST, Content-Type application/json par défaut, UNE position
 *     par requête, corps {"position": {...}, "device": {...}} (valeurs nulles omises), 2xx = succès ;
 *   - la configuration `forward.header` est découpée par lignes « Nom: valeur » : c'est le seul mécanisme
 *     d'authentification de Traccar (pas de signature). On utilise « Authorization: Bearer <secret> » ;
 *   - org/traccar/model/Position : `speed` en NŒUDS, `altitude` en mètres, `accuracy`, `course`, `valid`, `fixTime` ;
 *     attributs `ignition`, `sat`, `odometer` (mètres), `power` (volts), `alarm` ; org/traccar/model/Device : `uniqueId`.
 *
 * NON CONFIRMÉ par ces sources (à valider avec une vraie instance, voir docs/gps-tracking.md § 6) : le format de sérialisation
 * des dates. On accepte une chaîne ISO 8601 (Z ou décalage, avec ou sans millisecondes) et un horodatage en millisecondes.
 *
 * Configuration côté Traccar (traccar.xml) :
 *   <entry key='forward.url'>https://<site>/api/webhooks/tracking/traccar</entry>
 *   <entry key='forward.type'>json</entry>
 *   <entry key='forward.header'>Authorization: Bearer <TRACKING_WEBHOOK_SECRET_TRACCAR></entry>
 *   <entry key='forward.retry.enable'>true</entry>
 *
 * Choix de normalisation (jamais d'hypothèse sur le matériel : seul ce que Traccar transmet est repris) :
 *   - appareil = `device.uniqueId` (identifiant enregistré dans ClickDrive, en général l'IMEI) ; l'identifiant interne
 *     de Traccar (`device.id`, `position.id`) n'est pas utilisé : il se réinitialise avec la base de Traccar ;
 *   - horodatage = `fixTime` (heure du fix GPS) ; pas d'`event_id` : la base déduplique par (horodatage, lat, lon),
 *     ce qui rend sûres les nouvelles tentatives de Traccar ;
 *   - fix invalide (`valid: false`) : position ignorée (aucun repère n'est inventé) ;
 *   - vitesse : nœuds → km/h ; odomètre : mètres → km (attribut `odometer` seulement : `totalDistance` est une somme
 *     calculée par Traccar, pas l'odomètre du véhicule) ; tension : attribut `power` (volts) ;
 *   - alarmes : `powerCut` → boîtier débranché, `powerRestored` → rétablissement (seul couple dont Traccar fournit
 *     le début ET la fin) ; les autres alarmes (dont `tampering`, sans signal de fin) ne sont PAS converties en
 *     alertes, elles sont gardées telles quelles dans les métadonnées de la position ;
 *   - adresse, nom, téléphone, contact et tout autre champ ne sont jamais transmis à la base.
 */

export const TRACCAR_PROVIDER_ID = 'traccar';
/** 1 nœud = 1 mille marin par heure = 1,852 km/h */
export const KNOTS_TO_KMH = 1.852;

const BEARER = /^Bearer[ \t]+(\S+)$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

/** Empreinte de longueur fixe : la comparaison en temps constant ne dépend plus de la longueur du secret */
function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Traccar ne signe pas ses livraisons : seul un en-tête configuré (`forward.header`) les authentifie. Le secret est
 * comparé en temps constant, pour chaque secret valide (rotation), sans arrêt anticipé. Pas d'horodatage signé donc pas
 * de protection au rejeu au niveau de l'adaptateur : un rejeu n'a aucun effet (déduplication par la base, ordre des
 * événements), et le transport est protégé par HTTPS.
 */
function verify({ headers, secrets }: VerificationInput): VerificationResult {
  const header = headers.get('authorization');
  if (!header) return { ok: false, reason: 'missing_signature' };
  const match = BEARER.exec(header.trim());
  if (!match?.[1]) return { ok: false, reason: 'malformed_signature' };

  const received = digest(match[1]);
  let valid = false;
  for (const secret of secrets) {
    if (timingSafeEqual(received, digest(secret))) valid = true;
  }
  return valid ? { ok: true } : { ok: false, reason: 'invalid_signature' };
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const within = (value: number | undefined, min: number, max: number): number | undefined =>
  value !== undefined && value >= min && value <= max ? value : undefined;

/** Date ISO 8601 (Z ou décalage) ou horodatage en millisecondes → ISO UTC ; null si illisible */
export function toIsoDate(value: unknown): string | null {
  if (typeof value === 'number') {
    // Millisecondes depuis 1970 (1973 à 5138) : une valeur en secondes serait ambiguë, elle est refusée
    return Number.isFinite(value) && value >= 1e11 && value <= 1e14 ? new Date(value).toISOString() : null;
  }
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(/([+-]\d{2})$/, '$1:00');
  const milliseconds = Date.parse(normalized);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

type Normalized = { kind: 'event'; event: JsonObject } | { kind: 'ignored' } | { kind: 'invalid' };

function normalizePosition(deviceId: string, position: JsonObject): Normalized {
  const attributes = isObject(position.attributes) ? position.attributes : {};
  const alarms = typeof attributes.alarm === 'string' ? attributes.alarm.split(',').map((value) => value.trim()).filter(Boolean) : [];
  const powerDisconnected = alarms.includes('powerCut') ? true : alarms.includes('powerRestored') ? false : undefined;
  const hasFix = position.valid !== false;

  // Pas de fix GPS et aucun signal matériel exploitable : rien à enregistrer (ce n'est pas une erreur)
  if (!hasFix && powerDisconnected === undefined) return { kind: 'ignored' };

  const recordedAt = toIsoDate(position.fixTime);
  if (!recordedAt) return { kind: 'invalid' };

  const metadata: Record<string, string> = {};
  if (typeof position.protocol === 'string' && position.protocol) metadata.protocol = position.protocol.slice(0, 40);
  if (alarms.length > 0) metadata.alarm = alarms.join(',').slice(0, 200);

  const event: JsonObject = { device_id: deviceId, recorded_at: recordedAt, metadata };
  if (powerDisconnected !== undefined) event.power_disconnected = powerDisconnected;

  if (hasFix) {
    const latitude = finite(position.latitude);
    const longitude = finite(position.longitude);
    if (latitude === undefined || longitude === undefined) return { kind: 'invalid' };
    event.latitude = latitude;
    event.longitude = longitude;

    const knots = finite(position.speed);
    const speed = knots === undefined ? undefined : within(Math.round(knots * KNOTS_TO_KMH * 10) / 10, 0, 400);
    const course = finite(position.course);
    const accuracy = finite(position.accuracy);
    const satellites = finite(attributes.sat);
    const odometerMeters = finite(attributes.odometer);
    const optional: JsonObject = {
      speed_kmh: speed,
      heading_deg: course === undefined ? undefined : ((course % 360) + 360) % 360,
      altitude_m: within(finite(position.altitude), -1000, 100_000),
      // Traccar met 0 quand la précision est inconnue : ce n'est pas une précision parfaite
      accuracy_m: accuracy !== undefined && accuracy > 0 ? within(accuracy, 0, 1_000_000) : undefined,
      satellites: satellites !== undefined && Number.isInteger(satellites) ? within(satellites, 0, 100) : undefined,
      ignition: typeof attributes.ignition === 'boolean' ? attributes.ignition : undefined,
      odometer_km: odometerMeters === undefined ? undefined : within(odometerMeters / 1000, 0, 100_000_000),
      battery_v: within(finite(attributes.power), 0, 100),
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value !== undefined) event[key] = value;
    }
  }
  return { kind: 'event', event };
}

function parseDelivery(rawBody: string): ParseOutcome {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!isObject(json) || !isObject(json.position) || !isObject(json.device)) return { ok: false, reason: 'invalid_envelope' };

  const uniqueId = json.device.uniqueId;
  if (typeof uniqueId !== 'string' || uniqueId.trim() === '') return { ok: false, reason: 'invalid_envelope' };

  const normalized = normalizePosition(uniqueId.trim(), json.position);
  if (normalized.kind === 'ignored') return { ok: true, events: [], rejected: [] };

  // Même validation et mêmes bornes que le contrat normalisé : coordonnées, (0,0), plages, métadonnées, identifiant d'appareil
  const parsed = normalized.kind === 'event' ? gatewayEventSchema.safeParse(normalized.event) : null;
  if (!parsed?.success) return { ok: true, events: [], rejected: [{ index: 0, reason: 'invalid_event' }] };
  return { ok: true, events: [{ externalDeviceId: parsed.data.device_id, event: toIngestPayload(parsed.data) }], rejected: [] };
}

export const traccarAdapter: TrackingProviderAdapter = {
  id: TRACCAR_PROVIDER_ID,
  displayName: 'Traccar',
  status: 'available',
  description:
    'Serveur de suivi open source compatible avec de nombreux boîtiers OBD-II. Le serveur Traccar transmet chaque position en JSON, authentifiée par un en-tête « Authorization: Bearer ».',
  // Seules les fonctions que cet adaptateur sait convertir ; les capacités réelles du boîtier sont constatées à la réception
  capabilities: { ignition: true, tamper: false, powerStatus: true, odometer: true, accuracy: true },
  secretEnvVar: 'TRACKING_WEBHOOK_SECRET_TRACCAR',
  verifyRequest: verify,
  parseDelivery,
};
