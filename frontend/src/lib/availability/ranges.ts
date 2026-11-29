import { addDateDays, isValidDateOnly } from '@/lib/utils/date-only';
import { BLOCKING_BOOKING_STATUSES, isVehicleRentable, type AvailabilityFacts } from './status';

/**
 * Jours occupés d'un véhicule, pour le calendrier de réservation.
 *
 * Les plages sont des périodes AAAA-MM-JJ aux bornes INCLUSES (comme la contrainte d'exclusion et la fonction
 * SQL vehicle_availability) : une réservation du 10 au 15 occupe les 6 jours, et le client suivant ne peut pas
 * partir le 15. Rien d'autre que des dates ne quitte le serveur (ni identité, ni montant, ni statut).
 * Module pur : utilisable côté serveur (route) et côté navigateur (calendrier).
 */

export interface DateRangeIso {
  /** Premier jour occupé */
  start: string;
  /** Dernier jour occupé */
  end: string;
}

/** Fenêtre affichée : de `from` à `to`, bornes incluses */
export interface DateWindow {
  from: string;
  to: string;
}

/** Nombre de jours que le calendrier propose à l'avance (un an) */
export const CALENDAR_HORIZON_DAYS = 365;

/** Réunit les plages qui se chevauchent ou se touchent (10–12 et 13–15 donnent 10–15) ; ignore les plages invalides. */
export function mergeDateRanges(ranges: readonly DateRangeIso[]): DateRangeIso[] {
  const sorted = ranges
    .filter((range) => isValidDateOnly(range.start) && isValidDateOnly(range.end) && range.start <= range.end)
    .map((range) => ({ start: range.start, end: range.end }))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  const merged: DateRangeIso[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= addDateDays(last.end, 1)) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** Garde la partie des plages comprise dans la fenêtre */
export function clipDateRanges(ranges: readonly DateRangeIso[], window: DateWindow): DateRangeIso[] {
  return ranges
    .filter((range) => range.end >= window.from && range.start <= window.to)
    .map((range) => ({
      start: range.start < window.from ? window.from : range.start,
      end: range.end > window.to ? window.to : range.end,
    }));
}

/**
 * Plages occupées d'un véhicule sur une fenêtre, à partir des mêmes faits que evaluateAvailability :
 * réservations bloquantes non terminées + blocages déclarés par l'agence. Véhicule ou agence non
 * louable : toute la fenêtre est fermée.
 */
export function buildUnavailableRanges(
  facts: AvailabilityFacts,
  window: DateWindow,
  today: string
): { closed: boolean; ranges: DateRangeIso[] } {
  if (!isVehicleRentable(facts)) {
    return { closed: true, ranges: [{ start: window.from, end: window.to }] };
  }

  const blocking = new Set<string>(BLOCKING_BOOKING_STATUSES);
  const collected: DateRangeIso[] = [];
  for (const booking of facts.bookings) {
    if (blocking.has(booking.status) && booking.end_date >= today) {
      collected.push({ start: booking.start_date, end: booking.end_date });
    }
  }
  for (const block of facts.unavailability) {
    collected.push({ start: block.start_date, end: block.end_date });
  }
  return { closed: false, ranges: clipDateRanges(mergeDateRanges(collected), window) };
}

/* ====================================================================== */
/* Règles de sélection (calendrier)                                        */
/* ====================================================================== */

/** Ce jour est-il occupé ? */
export function isDateBlocked(date: string, ranges: readonly DateRangeIso[]): boolean {
  return ranges.some((range) => date >= range.start && date <= range.end);
}

/** Premier jour occupé strictement après `date` (null : aucun) */
export function nextBlockedDate(date: string, ranges: readonly DateRangeIso[]): string | null {
  for (const range of ranges) {
    if (range.end <= date) continue;
    return range.start > date ? range.start : addDateDays(date, 1);
  }
  return null;
}

/** La période [start, end] (bornes incluses) ne touche aucun jour occupé */
export function isPeriodFree(start: string, end: string, ranges: readonly DateRangeIso[]): boolean {
  return !ranges.some((range) => range.start <= end && start <= range.end);
}

/** Dernier jour de retour possible pour un départ donné : la veille du prochain jour occupé, au plus la fin de la fenêtre */
export function lastReturnDate(start: string, ranges: readonly DateRangeIso[], windowEnd: string): string {
  const next = nextBlockedDate(start, ranges);
  const cap = next ? addDateDays(next, -1) : windowEnd;
  return cap < windowEnd ? cap : windowEnd;
}

/**
 * Un départ est possible si le jour est libre, pas passé, et si le lendemain l'est aussi (le retour est au
 * moins le lendemain et son jour est lui aussi occupé pour le client).
 */
export function canDepartOn(date: string, ranges: readonly DateRangeIso[], today: string, windowEnd: string): boolean {
  if (!isValidDateOnly(date) || date < today) return false;
  const next = addDateDays(date, 1);
  if (next > windowEnd) return false;
  return !isDateBlocked(date, ranges) && !isDateBlocked(next, ranges);
}

/** Fenêtre standard du calendrier : d'aujourd'hui à un an */
export function calendarWindow(today: string): DateWindow {
  return { from: today, to: addDateDays(today, CALENDAR_HORIZON_DAYS) };
}
