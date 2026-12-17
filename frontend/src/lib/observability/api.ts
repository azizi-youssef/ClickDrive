import type { NextRequest } from 'next/server';
import { runWithRequestContext } from './context';
import { recordJobHeartbeat } from './heartbeat';
import { logger } from './logger';
import { reportError } from './reporter';
import { REQUEST_ID_HEADER, resolveRequestId } from './request-id';

/** Au-delà de ce délai (ms), une réponse API est journalisée en avertissement « lente » */
function slowApiThresholdMs(): number {
  const value = Number(process.env.SLOW_API_MS);
  return Number.isFinite(value) && value > 0 ? value : 2000;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RouteHandler = (request: NextRequest, ...rest: any[]) => Promise<Response> | Response;

function stamp(response: Response, requestId: string): Response {
  try {
    response.headers.set(REQUEST_ID_HEADER, requestId);
  } catch {
    // Réponse à en-têtes figés : l'identifiant reste dans les journaux
  }
  return response;
}

/**
 * Enveloppe d'une route API : identifiant de corrélation (repris du proxy), durée, statut, route.
 * Journalise `api.request` à chaque appel (avertissement si lent ou 4xx suspects, erreur si 5xx), signale
 * toute exception non rattrapée puis la relance (le comportement de la route ne change pas).
 * `route` est le MODÈLE d'adresse (« /api/bookings/[ref] »), jamais l'adresse réelle : pas de référence ni d'identifiant en clair.
 */
export function withObservability<H extends RouteHandler>(route: string, handler: H): H {
  const wrapped = async (request: NextRequest, ...rest: unknown[]): Promise<Response> => {
    const requestId = resolveRequestId(request?.headers?.get(REQUEST_ID_HEADER));
    const started = performance.now();
    return runWithRequestContext({ requestId, route, method: request?.method ?? 'GET' }, async () => {
      try {
        const response = await handler(request, ...rest);
        const durationMs = Math.round(performance.now() - started);
        const slow = durationMs > slowApiThresholdMs();
        const event = response.status >= 500 ? 'error' : slow || response.status === 429 ? 'warn' : 'info';
        logger[event]('api.request', { status: response.status, durationMs, slow: slow || undefined });
        return stamp(response, requestId);
      } catch (error) {
        const durationMs = Math.round(performance.now() - started);
        logger.error('api.request', { status: 500, durationMs, unhandled: true });
        reportError(error, { route, method: request?.method ?? 'GET', requestId, routeType: 'route' });
        throw error;
      }
    });
  };
  return wrapped as unknown as H;
}

/**
 * Tâche planifiée (GitHub Actions) : début, fin, durée et résultat journalisés sous `cron.run`.
 * Un refus d'authentification est `denied` (jamais confondu avec un échec), une réponse 4xx/5xx est `failed`.
 */
export function withCronMonitoring<H extends RouteHandler>(job: string, handler: H): H {
  return withObservability(`/api/cron/${job}`, async (request: NextRequest, ...rest: unknown[]) => {
    const started = performance.now();
    logger.info('cron.start', { job });
    let response: Response;
    try {
      response = await handler(request, ...rest);
    } catch (error) {
      const durationMs = Math.round(performance.now() - started);
      logger.error('cron.run', { job, status: 'failed', durationMs, thrown: true });
      await recordJobHeartbeat(job, 'failed', durationMs, error instanceof Error ? error.message : 'exception');
      throw error;
    }
    const status = response.status === 401 ? 'denied' : response.status >= 400 ? 'failed' : 'ok';
    // Un refus d'authentification (401) n'est pas une exécution de la tâche
    if (status !== 'denied') {
      await recordJobHeartbeat(job, status, performance.now() - started, status === 'failed' ? `HTTP ${response.status}` : undefined);
    }
    logger[status === 'ok' ? 'info' : status === 'denied' ? 'warn' : 'error']('cron.run', {
      job,
      status,
      httpStatus: response.status,
      durationMs: Math.round(performance.now() - started),
    });
    return response;
  }) as unknown as H;
}
