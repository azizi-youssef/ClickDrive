import { createHash } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/server';

const hits = new Map<string, { count: number; resetAt: number }>();

export type RateLimitResult =
  | { ok: true }
  | { ok: false; retryAfterSec: number };

export class RateLimitUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitUnavailableError';
  }
}

/** Local development fallback only. Production uses the shared database limiter below. */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  for (const [storedKey, entry] of hits) {
    if (now > entry.resetAt) hits.delete(storedKey);
  }
  if (hits.size >= 10_000 && !hits.has(key)) {
    const oldestKey = hits.keys().next().value;
    if (oldestKey) hits.delete(oldestKey);
  }
  const entry = hits.get(key);

  if (!entry || now > entry.resetAt) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }

  if (entry.count >= limit) {
    return { ok: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }

  entry.count += 1;
  return { ok: true };
}

/* ───────── Upstash Redis (limiteur partagé principal, optionnel) ─────────
 * Compteur à fenêtre fixe, atomique (INCR + expiration dans un seul script Lua : jamais de clé sans expiration, donc jamais
 * de blocage définitif). Appelé par l'API REST d'Upstash, sans dépendance supplémentaire. Variables : UPSTASH_REDIS_REST_URL et
 * UPSTASH_REDIS_REST_TOKEN (ou KV_REST_API_URL / KV_REST_API_TOKEN, nommées ainsi par l'intégration Vercel). Absentes, ou en
 * cas d'indisponibilité d'Upstash, le limiteur SQL ci-dessous prend le relais : une panne du cache ne bloque personne.
 */
const UPSTASH_TIMEOUT_MS = 1_500;
/* Disjoncteur : après un échec, Upstash est ignoré pendant ce délai (sinon chaque requête attendrait jusqu'au timeout
 * avant de retomber sur le limiteur SQL pendant toute la panne). */
const UPSTASH_COOLDOWN_MS = 30_000;
let upstashBlockedUntil = 0;

/** Réarme le disjoncteur (tests) */
export function resetUpstashCircuit(): void {
  upstashBlockedUntil = 0;
}
const UPSTASH_SCRIPT =
  "local c = redis.call('INCR', KEYS[1]) if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return {c, redis.call('PTTL', KEYS[1])}";

function upstashConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? '').trim();
  return url.startsWith('https://') && token ? { url, token } : null;
}

export async function checkUpstashRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult | null> {
  const config = upstashConfig();
  if (!config) return null;
  if (Date.now() < upstashBlockedUntil) return null;
  const redisKey = `rl:${createHash('sha256').update(key).digest('hex')}`;
  try {
    const response = await fetch(config.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', UPSTASH_SCRIPT, '1', redisKey, String(Math.max(1, Math.floor(windowMs)))]),
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => null);
    const result = body && typeof body === 'object' && 'result' in body ? (body as { result: unknown }).result : null;
    if (!response.ok || !Array.isArray(result) || typeof result[0] !== 'number') {
      upstashBlockedUntil = Date.now() + UPSTASH_COOLDOWN_MS;
      console.warn('[RateLimit] Upstash a répondu de façon inattendue (HTTP ' + response.status + ') : limiteur SQL utilisé.');
      return null;
    }
    const count = result[0];
    const ttlMs = typeof result[1] === 'number' && result[1] > 0 ? result[1] : windowMs;
    return count <= limit ? { ok: true } : { ok: false, retryAfterSec: Math.max(1, Math.ceil(ttlMs / 1000)) };
  } catch (error) {
    upstashBlockedUntil = Date.now() + UPSTASH_COOLDOWN_MS;
    console.warn('[RateLimit] Upstash indisponible, limiteur SQL utilisé :', error instanceof Error ? error.message : error);
    return null;
  }
}

export async function checkDistributedRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitResult | null> {
  const shared = await checkUpstashRateLimit(key, limit, windowMs);
  if (shared) return shared;

  const supabase = await createAdminClient();
  if (!supabase) return null;

  const keyHash = createHash('sha256').update(key).digest('hex');
  const { data, error } = await supabase.rpc('consume_api_rate_limit', {
    p_key_hash: keyHash,
    p_limit: limit,
    p_window_seconds: Math.ceil(windowMs / 1000),
  });
  if (error) {
    console.error('[RateLimit] Shared limiter failed:', error.message);
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[RateLimit] Falling back to local memory rate limiter in development.');
      return null;
    }
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new RateLimitUnavailableError(
        'Service de limitation indisponible. Appliquez la migration rate_limit_rpc et rechargez le cache du schéma Supabase.'
      );
    }
    throw new RateLimitUnavailableError(
      'Le service de limitation est indisponible. Vérifiez la migration Supabase et la connexion à la base de données.'
    );
  }
  const result = data?.[0];
  if (!result || typeof result.allowed !== 'boolean') {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[RateLimit] Invalid result from DB rate limiter, falling back to local memory.');
      return null;
    }
    throw new RateLimitUnavailableError(
      'Réponse invalide du service de limitation des requêtes.'
    );
  }
  return result.allowed
    ? { ok: true }
    : { ok: false, retryAfterSec: Math.max(1, Number(result.retry_after_sec) || 1) };
}

const IP_PATTERN = /^[0-9a-f.:]{2,45}$/i;

function validIp(value: string | null | undefined): string | null {
  const candidate = value?.trim();
  return candidate && IP_PATTERN.test(candidate) ? candidate : null;
}

/**
 * IP du client pour le limiteur d'abus.
 * Le 1er élément de X-Forwarded-For est fourni par le client et falsifiable : on privilégie les en-têtes
 * posés par la plateforme (Vercel, Cloudflare, proxy inverse), puis le dernier saut ajouté par le proxy.
 */
export function clientIpFromRequest(req: Request): string {
  const platformIp =
    validIp(req.headers.get('x-vercel-forwarded-for')?.split(',')[0]) ??
    validIp(req.headers.get('cf-connecting-ip')) ??
    validIp(req.headers.get('x-real-ip'));
  if (platformIp) return platformIp;

  const hops = (req.headers.get('x-forwarded-for') ?? '').split(',');
  return validIp(hops[hops.length - 1]) ?? 'unknown';
}
