import { describe, expect, it } from 'vitest';
import {
  buildUnavailableRanges,
  calendarWindow,
  canDepartOn,
  clipDateRanges,
  isDateBlocked,
  isPeriodFree,
  lastReturnDate,
  mergeDateRanges,
  nextBlockedDate,
} from './ranges';
import type { AvailabilityFacts } from './status';

const TODAY = '2030-06-10';
const WINDOW = { from: '2030-06-10', to: '2031-06-10' };

const rentable: Pick<AvailabilityFacts, 'vehicle' | 'agency'> = {
  vehicle: { status: 'AVAILABLE', published: true, archived_at: null },
  agency: { status: 'ACTIVE', archived_at: null },
};

describe('mergeDateRanges', () => {
  it('réunit les plages qui se chevauchent ou se touchent, et trie', () => {
    expect(
      mergeDateRanges([
        { start: '2030-07-13', end: '2030-07-15' },
        { start: '2030-07-10', end: '2030-07-12' },
        { start: '2030-07-14', end: '2030-07-20' },
        { start: '2030-08-01', end: '2030-08-02' },
      ])
    ).toEqual([
      { start: '2030-07-10', end: '2030-07-20' },
      { start: '2030-08-01', end: '2030-08-02' },
    ]);
  });

  it('ne réunit pas deux plages séparées par un jour libre', () => {
    expect(
      mergeDateRanges([
        { start: '2030-07-10', end: '2030-07-12' },
        { start: '2030-07-14', end: '2030-07-15' },
      ])
    ).toHaveLength(2);
  });

  it('ignore les plages invalides', () => {
    expect(mergeDateRanges([{ start: '2030-07-15', end: '2030-07-10' }, { start: 'nope', end: '2030-07-10' }])).toEqual([]);
  });
});

describe('clipDateRanges', () => {
  it('coupe à la fenêtre et écarte ce qui est hors fenêtre', () => {
    expect(
      clipDateRanges(
        [
          { start: '2030-06-01', end: '2030-06-12' },
          { start: '2031-06-05', end: '2031-07-01' },
          { start: '2029-01-01', end: '2029-02-01' },
        ],
        WINDOW
      )
    ).toEqual([
      { start: '2030-06-10', end: '2030-06-12' },
      { start: '2031-06-05', end: '2031-06-10' },
    ]);
  });
});

describe('buildUnavailableRanges', () => {
  it('garde les réservations bloquantes et les blocages agence, bornes incluses, sans les réservations terminées ni en attente', () => {
    const { closed, ranges } = buildUnavailableRanges(
      {
        ...rentable,
        bookings: [
          { start_date: '2030-07-01', end_date: '2030-07-05', status: 'CONFIRMED' },
          { start_date: '2030-07-06', end_date: '2030-07-08', status: 'ACTIVE' },
          { start_date: '2030-07-20', end_date: '2030-07-22', status: 'PENDING' },
          { start_date: '2030-07-25', end_date: '2030-07-27', status: 'CANCELLED' },
          { start_date: '2030-05-01', end_date: '2030-05-05', status: 'CONFIRMED' },
        ],
        unavailability: [{ start_date: '2030-09-01', end_date: '2030-09-03' }],
      },
      WINDOW,
      TODAY
    );
    expect(closed).toBe(false);
    expect(ranges).toEqual([
      { start: '2030-07-01', end: '2030-07-08' },
      { start: '2030-09-01', end: '2030-09-03' },
    ]);
  });

  it('ferme toute la fenêtre pour un véhicule non louable (archivé, agence inactive, en maintenance)', () => {
    const closedFacts = [
      { ...rentable, vehicle: { status: 'MAINTENANCE', published: true, archived_at: null } },
      { ...rentable, vehicle: { status: 'AVAILABLE', published: false, archived_at: null } },
      { ...rentable, agency: { status: 'SUSPENDED', archived_at: null } },
      { vehicle: null, agency: null },
    ];
    for (const facts of closedFacts) {
      expect(buildUnavailableRanges({ ...facts, bookings: [], unavailability: [] }, WINDOW, TODAY)).toEqual({
        closed: true,
        ranges: [{ start: WINDOW.from, end: WINDOW.to }],
      });
    }
  });
});

describe('règles de sélection', () => {
  const ranges = [
    { start: '2030-07-10', end: '2030-07-15' },
    { start: '2030-07-20', end: '2030-07-20' },
  ];
  const windowEnd = '2031-06-10';

  it('isDateBlocked : bornes incluses', () => {
    expect(isDateBlocked('2030-07-09', ranges)).toBe(false);
    expect(isDateBlocked('2030-07-10', ranges)).toBe(true);
    expect(isDateBlocked('2030-07-15', ranges)).toBe(true);
    expect(isDateBlocked('2030-07-16', ranges)).toBe(false);
  });

  it('nextBlockedDate : prochain jour occupé strictement après la date', () => {
    expect(nextBlockedDate('2030-07-01', ranges)).toBe('2030-07-10');
    expect(nextBlockedDate('2030-07-10', ranges)).toBe('2030-07-11');
    expect(nextBlockedDate('2030-07-15', ranges)).toBe('2030-07-20');
    expect(nextBlockedDate('2030-07-20', ranges)).toBeNull();
  });

  it('isPeriodFree : un seul jour de recouvrement suffit à refuser', () => {
    expect(isPeriodFree('2030-07-01', '2030-07-09', ranges)).toBe(true);
    expect(isPeriodFree('2030-07-01', '2030-07-10', ranges)).toBe(false);
    expect(isPeriodFree('2030-07-15', '2030-07-18', ranges)).toBe(false);
    expect(isPeriodFree('2030-07-16', '2030-07-19', ranges)).toBe(true);
    expect(isPeriodFree('2030-07-05', '2030-07-25', ranges)).toBe(false);
  });

  it('lastReturnDate : la veille du prochain jour occupé, plafonnée à la fin de la fenêtre', () => {
    expect(lastReturnDate('2030-07-01', ranges, windowEnd)).toBe('2030-07-09');
    expect(lastReturnDate('2030-07-16', ranges, windowEnd)).toBe('2030-07-19');
    expect(lastReturnDate('2030-07-21', ranges, windowEnd)).toBe(windowEnd);
  });

  it('canDepartOn : jour libre, lendemain libre, pas dans le passé, dans la fenêtre', () => {
    expect(canDepartOn('2030-07-01', ranges, TODAY, windowEnd)).toBe(true);
    expect(canDepartOn('2030-07-09', ranges, TODAY, windowEnd)).toBe(false); // le 10 est occupé : retour impossible
    expect(canDepartOn('2030-07-10', ranges, TODAY, windowEnd)).toBe(false);
    expect(canDepartOn('2030-07-19', ranges, TODAY, windowEnd)).toBe(false); // le 20 est occupé
    expect(canDepartOn('2030-06-09', ranges, TODAY, windowEnd)).toBe(false); // passé
    expect(canDepartOn(TODAY, ranges, TODAY, windowEnd)).toBe(true);
    expect(canDepartOn(windowEnd, ranges, TODAY, windowEnd)).toBe(false); // plus de lendemain dans la fenêtre
  });

  it('calendarWindow : d’aujourd’hui à un an', () => {
    expect(calendarWindow('2030-06-10')).toEqual({ from: '2030-06-10', to: '2031-06-10' });
  });
});
