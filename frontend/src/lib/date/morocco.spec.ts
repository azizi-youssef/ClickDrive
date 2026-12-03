import { describe, expect, it } from 'vitest';
import { moroccoCalendarWindow, moroccoToday } from './morocco';

describe('moroccoToday', () => {
  it('à 00:30 à Casablanca (23:30 UTC la veille), c’est déjà le lendemain', () => {
    // Africa/Casablanca est à UTC+1 hors Ramadan (juin 2026)
    expect(moroccoToday(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    expect(moroccoToday(new Date('2026-06-30T12:00:00Z'))).toBe('2026-06-30');
  });
});

describe('moroccoCalendarWindow', () => {
  it('du 1er du mois courant à la fin du mois suivant', () => {
    expect(moroccoCalendarWindow(new Date('2028-01-15T10:00:00Z'))).toEqual({ start: '2028-01-01', end: '2028-02-29' });
    expect(moroccoCalendarWindow(new Date('2027-12-10T10:00:00Z'))).toEqual({ start: '2027-12-01', end: '2028-01-31' });
  });

  it('passage de mois côté Casablanca', () => {
    expect(moroccoCalendarWindow(new Date('2026-06-30T23:30:00Z'))).toEqual({ start: '2026-07-01', end: '2026-08-31' });
  });
});
