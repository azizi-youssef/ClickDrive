import { currentRequestContext } from './context';
import { logger } from './logger';
import { redact, scrubString } from './redact';

/**
 * Remontée des erreurs serveur : toujours journalisées (structuré, données masquées) ; envoyées en plus à Sentry
 * SEULEMENT si SENTRY_DSN est défini. Envoi minimal par l'API HTTP « envelope » de Sentry, sans SDK ni dépendance :
 * ni utilisateur, ni en-têtes, ni corps de requête, ni cookies ; messages et piles passés par `redact`.
 * Une panne de Sentry ne peut jamais casser une requête (délai court, toute erreur avalée, débit plafonné).
 */

type ReportContext = { route?: string; method?: string; routeType?: string; requestId?: string; tags?: Record<string, string> };

const SEND_TIMEOUT_MS = 3000;
const MAX_EVENTS_PER_MINUTE = 20;

let windowStart = 0;
let sentInWindow = 0;

function allowSend(now = Date.now()): boolean {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    sentInWindow = 0;
  }
  if (sentInWindow >= MAX_EVENTS_PER_MINUTE) return false;
  sentInWindow += 1;
  return true;
}

/** Réinitialise le plafond de débit (tests) */
export function resetReporterRateLimit(): void {
  windowStart = 0;
  sentInWindow = 0;
}

export type ParsedDsn = { endpoint: string; publicKey: string; dsn: string };

/** https://<clé publique>@<hôte>/<projet> → adresse d'ingestion ; null si la valeur n'est pas une adresse https valide */
export function parseSentryDsn(raw: string | undefined): ParsedDsn | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    const projectId = url.pathname.replace(/^\/+|\/+$/g, '');
    if (url.protocol !== 'https:' || !url.username || !/^\d+$/.test(projectId)) return null;
    return { endpoint: `https://${url.host}/api/${projectId}/envelope/`, publicKey: url.username, dsn: `https://${url.username}@${url.host}/${projectId}` };
  } catch {
    return null;
  }
}

/** Évènement Sentry construit à partir d'une erreur : uniquement des champs masqués */
export function buildSentryEvent(error: unknown, context: ReportContext, eventId: string): Record<string, unknown> {
  const safe = redact(error instanceof Error ? error : new Error(String(error))) as { name?: string; message?: string; stack?: string };
  return {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: 'node',
    level: 'error',
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    server_name: 'clickdrive',
    exception: { values: [{ type: safe.name ?? 'Error', value: safe.message ?? '' }] },
    tags: { ...(context.tags ?? {}), ...(context.route ? { route: scrubString(context.route) } : {}), ...(context.routeType ? { routeType: context.routeType } : {}), ...(context.requestId ? { requestId: context.requestId } : {}) },
    extra: { stack: safe.stack, method: context.method },
  };
}

async function sendToSentry(error: unknown, context: ReportContext): Promise<void> {
  const dsn = parseSentryDsn(process.env.SENTRY_DSN);
  if (!dsn || !allowSend()) return;
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const event = buildSentryEvent(error, context, eventId);
  const envelope = [
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn.dsn }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    await fetch(dsn.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=clickdrive-lite/1.0, sentry_key=${dsn.publicKey}`,
      },
      body: envelope,
      signal: controller.signal,
    });
  } catch {
    // Sentry injoignable : l'erreur reste dans les journaux, jamais d'effet sur la requête
  } finally {
    clearTimeout(timer);
  }
}

/** À appeler pour toute erreur serveur inattendue (5xx, exception non rattrapée) */
export function reportError(error: unknown, context: ReportContext = {}): void {
  const requestContext = currentRequestContext();
  const merged: ReportContext = {
    ...context,
    requestId: context.requestId ?? requestContext?.requestId,
    route: context.route ?? requestContext?.route,
    method: context.method ?? requestContext?.method,
  };
  logger.error('error.unhandled', { error, route: merged.route, method: merged.method, routeType: merged.routeType, requestId: merged.requestId });
  void sendToSentry(error, merged);
}
