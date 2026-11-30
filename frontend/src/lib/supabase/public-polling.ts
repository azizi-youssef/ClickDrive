/**
 * Rafraîchissement des pages publiques (recherche, fiche véhicule, fiche agence).
 *
 * Pas de WebSocket Supabase pour un visiteur anonyme : le catalogue est servi depuis un cache partagé de
 * quelques secondes, le sondage suffit, et chaque onglet ouvert ne consomme plus de connexion Realtime
 * (plafond de l'offre) ni de contrôle d'accès par modification en base.
 *
 * Intervalle de 45 s, étalé de ±20 % pour que les visiteurs ne se synchronisent pas sur le même instant
 * (le sondage ne tourne que dans un onglet visible, et repart au retour sur l'onglet).
 */
export const PUBLIC_POLL_INTERVAL_MS = 45_000;
export const PUBLIC_POLL_JITTER = 0.2;
