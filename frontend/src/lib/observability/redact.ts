/**
 * Masquage des données personnelles et des secrets avant toute journalisation ou envoi à un service tiers.
 * Deux niveaux : par NOM de champ (mot de passe, jeton, e-mail, téléphone, CIN, permis…) et par CONTENU
 * (e-mail, jeton Bearer/JWT, clé API, numéro de téléphone marocain dans un message d'erreur, paramètre d'URL secret).
 */

export const REDACTED = '[REDACTED]';

/** Mots courts (CIN, RIB, tel, dob) reconnus seulement entre séparateurs : « hotel » ou « decin » ne sont pas masqués */
const SENSITIVE_KEY = new RegExp(
  '(pass(word|wd)?|secret|token|authorization|cookie|api[-_]?key|apikey|service[-_]?role|credential|session|signature|otp|iban|' +
    'details|hint|cvv|card|licen[cs]e|passport|birth|phone|whatsapp|e-?mail|address|adresse|' +
    '(full|first|last|customer|author)[-_]?name|customer[-_]?notes|national[-_]?id|bearer|dsn|private[-_]?key)' +
    '|(^|[-_.])(cin|rib|tel|telephone|dob|pwd)($|[-_.])',
  'i'
);

const PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[JWT]'],
  [/\b(?:sk|pk|rk|sbp|sb_secret|sb_publishable)_[A-Za-z0-9_-]{16,}/g, '[API_KEY]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]'],
  [/(?:\+|00)212[\s.-]?[5-7](?:[\s.-]?\d){8}\b/g, '[PHONE]'],
  [/\b0[5-7](?:[\s.-]?\d{2}){4}\b/g, '[PHONE]'],
  [/([?&](?:token|access_token|refresh_token|key|apikey|api_key|secret|signature|sig|code|password)=)[^&\s"']+/gi, '$1[REDACTED]'],
];

const MAX_STRING = 2000;
const MAX_DEPTH = 6;
const MAX_KEYS = 60;
const MAX_ITEMS = 30;

/** Masque le contenu d'une chaîne (messages d'erreur, URL, piles d'appel) */
export function scrubString(value: string): string {
  let out = value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…[tronqué]` : value;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

function serializeError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = { name: error.name, message: scrubString(error.message) };
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') out.code = code;
  if (error.stack) out.stack = scrubString(error.stack.split('\n').slice(0, 12).join('\n'));
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined && depth < MAX_DEPTH) out.cause = redact(cause, depth + 1, seen);
  return out;
}

/** Copie sûre d'une valeur quelconque : champs sensibles masqués, chaînes nettoyées, cycles et tailles bornés */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== 'object') return undefined;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return serializeError(value, depth, seen);
  if (depth >= MAX_DEPTH) return '[Profondeur max]';
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => redact(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (count++ >= MAX_KEYS) {
      out['…'] = 'champs supplémentaires omis';
      break;
    }
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1, seen);
  }
  return out;
}

/** Adresse sans paramètres de requête (les paramètres peuvent porter un jeton, un e-mail, un numéro de réservation) */
export function pathOnly(url: string): string {
  try {
    return new URL(url, 'http://local').pathname;
  } catch {
    return scrubString(url.split('?')[0] ?? '');
  }
}
