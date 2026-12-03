/**
 * Dates « civiles » de l'agence : les réservations sont des jours (AAAA-MM-JJ) du Maroc.
 * `new Date().toISOString()` donne le jour UTC : entre minuit et 1 h (Casablanca) il est encore la veille, et un départ du jour
 * ou un retard apparaîtrait un jour trop tard.
 */
const MOROCCO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Jour courant à Casablanca, AAAA-MM-JJ */
export function moroccoToday(now: Date = new Date()): string {
  return MOROCCO_DAY.format(now);
}

/** Premier jour du mois courant (Casablanca) et dernier jour du mois suivant, AAAA-MM-JJ : fenêtre par défaut du calendrier */
export function moroccoCalendarWindow(now: Date = new Date()): { start: string; end: string } {
  const today = moroccoToday(now);
  const [year, month] = today.split('-').map(Number) as [number, number];
  // « month » est déjà 1-based : le jour 0 du mois d'après le mois suivant est le dernier jour du mois suivant
  const end = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  return { start: `${today.slice(0, 7)}-01`, end };
}
