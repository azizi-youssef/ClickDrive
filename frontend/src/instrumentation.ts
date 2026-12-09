import type { Instrumentation } from 'next';

/**
 * Hook de Next.js appelé pour toute erreur non rattrapée (rendu serveur, route API, action serveur, proxy).
 * L'erreur est journalisée et, si SENTRY_DSN est défini, remontée ; l'identifiant de requête (en-tête posé par le proxy)
 * relie cette erreur au journal de la requête. Aucun corps de requête, cookie ni en-tête d'autorisation n'est transmis.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === 'edge') return;
  const { reportError } = await import('@/lib/observability/reporter');
  const header = request.headers['x-request-id'];
  reportError(error, {
    route: context.routePath,
    method: request.method,
    routeType: context.routeType,
    requestId: Array.isArray(header) ? header[0] : header,
  });
};
