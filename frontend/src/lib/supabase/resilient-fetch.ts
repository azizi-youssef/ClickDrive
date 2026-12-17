import { logger } from '@/lib/observability/logger';

/**
 * `fetch` résilient pour tous les clients Supabase côté serveur.
 *
 * - Délai d'attente par requête (sans lui, un Supabase lent garde la fonction jusqu'à `maxDuration`).
 * - Reprises (2 maximum, avec attente aléatoire) pour les seules requêtes idempotentes (GET / HEAD) en cas
 *   d'erreur réseau, de délai dépassé ou de 502 / 503 / 504. Jamais pour une écriture ou un RPC (POST).
 * - Disjoncteur : après 5 échecs consécutifs, les appels échouent immédiatement pendant 10 s (puis une
 *   sonde est autorisée). Évite d'empiler des requêtes sur une base indisponible. Les routes déjà
 *   « fail-closed » (disponibilité = UNKNOWN) se comportent comme pour toute panne réseau.
 *
 * L'état du disjoncteur est local à l'instance serverless : c'est volontaire (aucune dépendance partagée).
 */

export class SupabaseCircuitOpenError extends TypeError {
  constructor() {
    super('Supabase temporairement indisponible (disjoncteur ouvert).');
    this.name = 'SupabaseCircuitOpenError';
  }
}

export interface ResilientFetchOptions {
  readTimeoutMs: number;
  writeTimeoutMs: number;
  storageTimeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  failureThreshold: number;
  openMs: number;
}

const DEFAULTS: ResilientFetchOptions = {
  readTimeoutMs: 8_000,
  writeTimeoutMs: 15_000,
  storageTimeoutMs: 30_000,
  maxRetries: 2,
  retryBaseMs: 150,
  failureThreshold: 5,
  openMs: 10_000,
};

const RETRYABLE_STATUS = new Set([502, 503, 504]);

function envMs(name: string): number | undefined {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function resolveUrl(input: RequestInfo | URL): URL | null {
  try {
    if (typeof input === 'string') return new URL(input);
    if (input instanceof URL) return input;
    return new URL(input.url);
  } catch {
    return null;
  }
}

/** Famille de l'appel (jamais l'adresse complète : elle peut contenir des identifiants) */
function surfaceOf(url: URL | null): string {
  const match = url?.pathname.match(/^\/(rest|auth|storage|realtime|functions)\/v1/);
  return match ? `/${match[1]}/v1` : 'other';
}

export interface CircuitSnapshot {
  state: 'closed' | 'open' | 'half-open';
  consecutiveFailures: number;
  openUntil: number | null;
}

export function createResilientFetch(
  overrides: Partial<ResilientFetchOptions> = {},
  baseFetch: typeof fetch = (...args) => globalThis.fetch(...args)
) {
  const options: ResilientFetchOptions = {
    ...DEFAULTS,
    readTimeoutMs: envMs('SUPABASE_FETCH_TIMEOUT_MS') ?? DEFAULTS.readTimeoutMs,
    ...overrides,
  };
  let consecutiveFailures = 0;
  let openUntil = 0;
  let probing = false;

  function snapshot(now = Date.now()): CircuitSnapshot {
    if (openUntil && now < openUntil) return { state: 'open', consecutiveFailures, openUntil };
    if (consecutiveFailures >= options.failureThreshold) return { state: 'half-open', consecutiveFailures, openUntil: null };
    return { state: 'closed', consecutiveFailures, openUntil: null };
  }

  function recordSuccess() {
    consecutiveFailures = 0;
    openUntil = 0;
    probing = false;
  }

  function recordFailure(surface: string) {
    consecutiveFailures += 1;
    probing = false;
    if (consecutiveFailures >= options.failureThreshold) {
      const wasClosed = openUntil === 0 || Date.now() >= openUntil;
      openUntil = Date.now() + options.openMs;
      if (wasClosed) logger.error('supabase.circuit_open', { surface, consecutiveFailures, openMs: options.openMs });
    }
  }

  const resilient = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = resolveUrl(input);
    const surface = surfaceOf(url);
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    const idempotent = method === 'GET' || method === 'HEAD';

    const state = snapshot();
    if (state.state === 'open') throw new SupabaseCircuitOpenError();
    if (state.state === 'half-open') {
      if (probing) throw new SupabaseCircuitOpenError();
      probing = true;
    }

    const timeoutMs =
      surface === '/storage/v1' ? options.storageTimeoutMs : idempotent ? options.readTimeoutMs : options.writeTimeoutMs;
    const attempts = idempotent ? options.maxRetries + 1 : 1;
    let lastError: unknown;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const callerSignal = init?.signal ?? undefined;
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);
      try {
        const response = await baseFetch(input, { ...init, signal });
        if (RETRYABLE_STATUS.has(response.status) && attempt < attempts - 1) {
          lastError = new Error(`HTTP ${response.status}`);
          logger.warn('supabase.retry', { surface, method, attempt: attempt + 1, status: response.status });
        } else {
          if (RETRYABLE_STATUS.has(response.status)) recordFailure(surface);
          else recordSuccess();
          return response;
        }
      } catch (error) {
        // Annulation voulue par l'appelant : ni reprise ni échec compté
        if (callerSignal?.aborted) {
          probing = false;
          throw error;
        }
        lastError = error;
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        if (attempt < attempts - 1) {
          logger.warn('supabase.retry', { surface, method, attempt: attempt + 1, timedOut });
        } else {
          logger.error('supabase.request_failed', { surface, method, timedOut, attempts: attempt + 1 });
          recordFailure(surface);
          throw error;
        }
      }
      const wait = options.retryBaseMs * 2 ** attempt * (0.5 + Math.random());
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    recordFailure(surface);
    throw lastError instanceof Error ? lastError : new Error('Supabase injoignable');
  };

  return Object.assign(resilient, { circuit: snapshot });
}

/** Instance partagée par les clients serveur (une par instance serverless) */
export const supabaseFetch = createResilientFetch();

export function getSupabaseCircuit(): CircuitSnapshot {
  return supabaseFetch.circuit();
}
