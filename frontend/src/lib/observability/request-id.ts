/** Identifiant de corrélation d'une requête : posé par le proxy, relayé aux routes, renvoyé dans l'en-tête de réponse */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Forme acceptée pour un identifiant reçu : jamais de retour à la ligne ni d'espace (pas d'injection dans les journaux) */
const VALID_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$/;

/** Reprend l'identifiant fourni par un relais de confiance s'il est bien formé, sinon en crée un */
export function resolveRequestId(incoming: string | null | undefined): string {
  if (incoming && VALID_REQUEST_ID.test(incoming)) return incoming;
  return crypto.randomUUID();
}
