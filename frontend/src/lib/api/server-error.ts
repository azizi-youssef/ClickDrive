import { NextResponse } from 'next/server';
import { PrivilegedAccessUnavailableError } from '@/lib/supabase/privileged';
import { logger } from '@/lib/observability/logger';
import { reportError } from '@/lib/observability/reporter';

/**
 * Réponse 500 des routes API : le détail technique (base de données, pile d'appel…) est journalisé
 * côté serveur et n'est jamais renvoyé au navigateur, qui reçoit un message neutre.
 * Un service sécurisé non configuré (clé service-role absente) donne 503.
 */
export function serverError(
  error: unknown,
  tag: string,
  message = 'Une erreur est survenue. Réessayez dans un instant.',
  status = 500
) {
  if (error instanceof PrivilegedAccessUnavailableError) {
    // Configuration manquante : journalisée, mais pas une erreur de code à remonter
    logger.error('api.service_unavailable', { tag, error });
    return NextResponse.json({ success: false, error: error.message }, { status: 503 });
  }
  // Erreur inattendue : journal structuré (données masquées) et remontée au service d'erreurs s'il est configuré
  reportError(error, { route: tag, routeType: 'route' });
  return NextResponse.json({ success: false, error: message }, { status });
}
