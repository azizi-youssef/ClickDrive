'use client';

import { heading } from '@/lib/design/tokens';
import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, CalendarDays, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { addDateDays, isValidDateOnly } from '@/lib/utils/date-only';
import {
  canDepartOn,
  isDateBlocked,
  isPeriodFree,
  lastReturnDate,
  type DateRangeIso,
} from '@/lib/availability/ranges';
import { cn } from '@/lib/utils';
import type { UnavailableRangesStatus } from './useUnavailableRanges';

/**
 * Calendrier de choix de la période de location (départ puis retour).
 *
 * Les jours déjà réservés ou bloqués par l'agence sont grisés, barrés et impossibles à choisir : à la souris, au
 * toucher comme au clavier (ils restent atteignables au clavier pour que le lecteur d'écran annonce « déjà
 * réservé », mais rien ne s'y passe). Règles (mêmes que le serveur, bornes incluses) :
 *   - un départ exige un jour libre ET un lendemain libre (le retour est au moins le lendemain) ;
 *   - un retour va jusqu'à la veille du prochain jour occupé : au-delà, les jours sont grisés, car la période
 *     recouvrirait des jours réservés.
 * Le serveur reste juge : il re-vérifie la disponibilité à l'envoi de la demande.
 */

export type CalendarMode = 'start' | 'end';

export interface RentalCalendarProps {
  id: string;
  /** Date en cours de choix à l'ouverture : le départ ou le retour */
  mode: CalendarMode;
  startDate: string;
  endDate: string;
  today: string;
  /** Dernier jour proposé */
  windowEnd: string;
  ranges: readonly DateRangeIso[];
  status: UnavailableRangesStatus;
  /** `finished` : le retour vient d'être choisi, la période est complète */
  onSelect: (period: { startDate: string; endDate: string }, finished: boolean) => void;
  onClose: () => void;
  onRetry: () => void;
  className?: string;
}

type DayKind = 'free' | 'past' | 'beyond' | 'booked' | 'tooShort' | 'afterBooked';

const pad = (value: number) => String(value).padStart(2, '0');
const monthOf = (iso: string) => iso.slice(0, 7);

function addMonths(month: string, count: number): string {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const total = year * 12 + (monthNumber - 1) + count;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${pad((total % 12) + 1)}`;
}

function daysInMonth(month: string): number {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

/** 0 = lundi … 6 = dimanche */
function weekdayIndex(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

/** Même jour du mois voisin, ramené au dernier jour si le mois est plus court */
function shiftMonth(iso: string, count: number): string {
  const target = addMonths(monthOf(iso), count);
  const day = Math.min(Number(iso.slice(8, 10)), daysInMonth(target));
  return `${target}-${pad(day)}`;
}

export function RentalCalendar({
  id,
  mode: initialMode,
  startDate,
  endDate,
  today,
  windowEnd,
  ranges,
  status,
  onSelect,
  onClose,
  onRetry,
  className,
}: RentalCalendarProps) {
  const { t, fmt, date, isRTL } = useTranslation();
  const c = t.booking.calendar;
  const titleId = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);

  const [mode, setMode] = useState<CalendarMode>(initialMode);
  const [announcement, setAnnouncement] = useState('');
  const [hover, setHover] = useState<string | null>(null);

  const startValid = isValidDateOnly(startDate) && canDepartOn(startDate, ranges, today, windowEnd);
  // Départ inutilisable (jour réservé, passé…) : le retour n'a pas de sens, on redemande d'abord le départ
  const activeMode: CalendarMode = mode === 'end' && startValid ? 'end' : 'start';
  const returnLimit = startValid ? lastReturnDate(startDate, ranges, windowEnd) : null;

  const target = activeMode === 'end' && isValidDateOnly(endDate) ? endDate : isValidDateOnly(startDate) ? startDate : today;
  const initialFocus = target < today ? today : target > windowEnd ? windowEnd : target;
  const [focusDate, setFocusDate] = useState(initialFocus);
  const [month, setMonth] = useState(monthOf(initialFocus));

  // La période affichée (reprise d'une recherche, par exemple) recouvre des jours réservés
  const periodConflicts =
    status === 'ready' && isValidDateOnly(startDate) && isValidDateOnly(endDate) && startDate <= endDate && !isPeriodFree(startDate, endDate, ranges);

  const minMonth = monthOf(today);
  const maxMonth = monthOf(windowEnd);

  const kindOf = (day: string): DayKind => {
    if (day < today) return 'past';
    if (day > windowEnd) return 'beyond';
    if (isDateBlocked(day, ranges)) return 'booked';
    if (activeMode === 'end' && returnLimit && day > startDate) return day <= returnLimit ? 'free' : 'afterBooked';
    return canDepartOn(day, ranges, today, windowEnd) ? 'free' : 'tooShort';
  };

  const choose = (day: string) => {
    if (status === 'loading' || kindOf(day) !== 'free') return;
    if (activeMode === 'start' || day <= startDate) {
      // Départ : on garde le retour s'il reste possible, sinon le lendemain (libre : garanti par canDepartOn)
      const keepEnd =
        isValidDateOnly(endDate) && endDate > day && endDate <= lastReturnDate(day, ranges, windowEnd) && isPeriodFree(day, endDate, ranges);
      setMode('end');
      setAnnouncement(fmt(c.afterStart, { date: date(day, 'long') }));
      onSelect({ startDate: day, endDate: keepEnd ? endDate : addDateDays(day, 1) }, false);
    } else {
      setAnnouncement(fmt(c.afterEnd, { start: date(startDate, 'long'), end: date(day, 'long') }));
      onSelect({ startDate, endDate: day }, true);
    }
  };

  // Place le focus sur le jour choisi à l'ouverture et après chaque déplacement au clavier
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`button[data-date="${focusDate}"]`)?.focus();
  }, [focusDate, month]);
  useEffect(() => {
    gridRef.current?.querySelector<HTMLButtonElement>(`button[data-date="${initialFocus}"]`)?.focus({ preventScroll: false });
    // une seule fois, à l'ouverture
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goTo = (day: string) => {
    const bounded = day < today ? today : day > windowEnd ? windowEnd : day;
    moveFocus.current = true;
    setFocusDate(bounded);
    setMonth(monthOf(bounded));
  };

  const onGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const horizontal = isRTL ? -1 : 1;
    switch (event.key) {
      case 'ArrowRight':
        goTo(addDateDays(focusDate, horizontal));
        break;
      case 'ArrowLeft':
        goTo(addDateDays(focusDate, -horizontal));
        break;
      case 'ArrowDown':
        goTo(addDateDays(focusDate, 7));
        break;
      case 'ArrowUp':
        goTo(addDateDays(focusDate, -7));
        break;
      case 'Home':
        goTo(addDateDays(focusDate, -weekdayIndex(focusDate)));
        break;
      case 'End':
        goTo(addDateDays(focusDate, 6 - weekdayIndex(focusDate)));
        break;
      case 'PageUp':
        goTo(shiftMonth(focusDate, -1));
        break;
      case 'PageDown':
        goTo(shiftMonth(focusDate, 1));
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const monthCells = (() => {
    const first = `${month}-01`;
    const lead = weekdayIndex(first);
    const total = Math.ceil((lead + daysInMonth(month)) / 7) * 7;
    return Array.from({ length: total }, (_, index) => {
      const dayNumber = index - lead + 1;
      return dayNumber >= 1 && dayNumber <= daysInMonth(month) ? `${month}-${pad(dayNumber)}` : null;
    });
  })();
  const weeks = Array.from({ length: monthCells.length / 7 }, (_, row) => monthCells.slice(row * 7, row * 7 + 7));
  const weekdays = Array.from({ length: 7 }, (_, index) => date(addDateDays('2024-01-01', index), 'weekdayShort'));

  const reasonOf = (kind: DayKind) =>
    kind === 'booked' ? c.booked : kind === 'past' ? c.past : kind === 'tooShort' ? c.tooShort : kind === 'afterBooked' ? c.afterBooked : kind === 'beyond' ? c.beyond : '';

  const Prev = isRTL ? ChevronRight : ChevronLeft;
  const Next = isRTL ? ChevronLeft : ChevronRight;

  return (
    <div
      id={id}
      role="group"
      aria-label={c.group}
      className={cn('rounded-2xl border border-slate-200 bg-white p-3 shadow-sm', className)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          // Dans la fenêtre de demande, Échap ferme d'abord le calendrier, pas la fenêtre
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <p className="flex min-w-0 items-center gap-2 text-[13px] font-bold text-ink">
          <CalendarDays className="h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
          <span className="truncate">{activeMode === 'start' ? c.chooseStart : c.chooseEnd}</span>
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label={c.close}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 pb-1">
        <button
          type="button"
          onClick={() => setMonth(addMonths(month, -1))}
          disabled={month <= minMonth}
          aria-label={c.prevMonth}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-ink transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
        >
          <Prev className="h-5 w-5" aria-hidden="true" />
        </button>
        <h3 id={titleId} aria-live="polite" className={`capitalize ${heading.block}`}>
          {date(`${month}-01`, 'monthYear')}
        </h3>
        <button
          type="button"
          onClick={() => setMonth(addMonths(month, 1))}
          disabled={month >= maxMonth}
          aria-label={c.nextMonth}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-ink transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
        >
          <Next className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      {periodConflicts && (
        <p className="mb-2 flex items-start gap-1.5 rounded-xl bg-brand-soft p-2.5 text-xs font-semibold text-action-hover">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {c.conflict}
        </p>
      )}
      {status === 'loading' && (
        <p role="status" className="mb-1 flex items-center gap-2 px-1 text-xs font-medium text-ink-secondary">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {c.loading}
        </p>
      )}
      {status === 'error' && (
        <div role="alert" className="mb-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {c.loadFailed}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 inline-flex min-h-9 items-center rounded-lg bg-white px-3 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"
          >
            {c.retry}
          </button>
        </div>
      )}

      <div
        ref={gridRef}
        role="grid"
        aria-labelledby={titleId}
        aria-busy={status === 'loading' || undefined}
        onKeyDown={onGridKeyDown}
        onMouseLeave={() => setHover(null)}
        className={cn(status === 'loading' && 'pointer-events-none opacity-60')}
      >
        <div role="row" className="grid grid-cols-7">
          {weekdays.map((label, index) => (
            <div key={index} role="columnheader" className="py-1 text-center text-[11px] font-bold uppercase text-slate-500">
              {label}
            </div>
          ))}
        </div>
        {weeks.map((week, row) => (
          <div key={row} role="row" className="grid grid-cols-7 gap-y-1">
            {week.map((day, column) => {
              if (!day) return <div key={column} role="gridcell" aria-hidden="true" />;
              const kind = kindOf(day);
              const selectable = kind === 'free';
              const isStart = day === startDate;
              const isEnd = day === endDate && isValidDateOnly(endDate);
              const inRange = isValidDateOnly(startDate) && isValidDateOnly(endDate) && day > startDate && day < endDate;
              const inPreview = activeMode === 'end' && hover !== null && selectable && day > startDate && day <= hover && hover > startDate && startValid;
              const qualifiers = [
                kind !== 'free' ? reasonOf(kind) : '',
                isStart ? c.startDay : '',
                isEnd ? c.endDay : '',
                inRange ? c.inPeriod : '',
              ].filter(Boolean);
              return (
                <div key={day} role="gridcell" aria-selected={isStart || isEnd || inRange || undefined} className="relative">
                  <button
                    type="button"
                    data-date={day}
                    data-state={kind}
                    tabIndex={day === focusDate ? 0 : -1}
                    aria-disabled={!selectable || undefined}
                    aria-label={[date(day, 'long'), ...qualifiers].join(', ')}
                    aria-current={day === today ? 'date' : undefined}
                    onClick={() => choose(day)}
                    onMouseEnter={() => setHover(selectable ? day : null)}
                    onFocus={() => setFocusDate(day)}
                    className={cn(
                      'flex h-11 w-full items-center justify-center text-sm font-semibold tabular-nums transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ink',
                      // Un jour réservé reste rayé et barré même dans la période affichée (ou comme départ / retour
                      // affiché) : la période d'une recherche peut en contenir ; le contour signale alors la borne.
                      kind === 'booked'
                        ? cn(
                            'cursor-not-allowed rounded-lg bg-slate-100 text-slate-500 line-through decoration-slate-400 [background-image:repeating-linear-gradient(135deg,transparent_0_5px,rgb(152_162_179/0.35)_5px_6px)]',
                            (isStart || isEnd) && 'ring-2 ring-inset ring-ink'
                          )
                        : isStart || isEnd
                          ? cn('bg-ink text-white', isStart ? 'rounded-s-lg' : 'rounded-e-lg', isStart && isEnd && 'rounded-lg')
                          : inRange || inPreview
                            ? 'bg-slate-100 text-ink'
                            : selectable
                              ? 'rounded-lg text-ink hover:bg-slate-100'
                              : 'cursor-not-allowed rounded-lg text-slate-300',
                      day === today && !isStart && !isEnd && 'ring-1 ring-inset ring-slate-300'
                    )}
                  >
                    {Number(day.slice(8, 10))}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Légende : le rayé gris est « déjà réservé » ; jamais la couleur seule (texte barré et rayures) */}
      <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2.5 text-xs text-ink-secondary">
        <li className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded border border-slate-300 bg-white" aria-hidden="true" />
          {c.legendFree}
        </li>
        <li className="flex items-center gap-1.5">
          <span
            className="h-4 w-4 rounded border border-slate-300 bg-slate-100 [background-image:repeating-linear-gradient(135deg,transparent_0_3px,rgb(152_162_179/0.55)_3px_4px)]"
            aria-hidden="true"
          />
          {c.legendBooked}
        </li>
        <li className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded bg-ink" aria-hidden="true" />
          {c.legendSelected}
        </li>
      </ul>

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/**
 * Bouton qui affiche une date (départ ou retour) et ouvre le calendrier : remplace le champ date natif,
 * qui ne peut pas griser des jours précis.
 */
export function RentalDateButton({
  id,
  label,
  value,
  expanded,
  controls,
  invalid,
  describedBy,
  onClick,
  className,
}: {
  id: string;
  /** Libellé du champ (« Départ », « Retour ») : le nom accessible = libellé + date complète */
  label: string;
  value: string;
  expanded: boolean;
  /** Identifiant du calendrier, renseigné seulement quand il est ouvert */
  controls?: string;
  invalid?: boolean;
  describedBy?: string;
  onClick: () => void;
  className?: string;
}) {
  const { date } = useTranslation();
  return (
    <button
      id={id}
      type="button"
      // Le nom accessible contient le texte visible (date courte, WCAG 2.5.3 « Label in Name ») puis le jour de la semaine
      aria-label={isValidDateOnly(value) ? `${label}, ${date(value, 'medium')}, ${date(value, 'weekdayLong')}` : label}
      aria-expanded={expanded}
      aria-controls={controls}
      data-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onClick={onClick}
      className={cn(
        'flex h-12 w-full items-center justify-between gap-2 rounded-xl border bg-canvas px-2.5 text-start text-sm font-semibold min-[360px]:px-3 min-[360px]:text-[15px] text-ink transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 data-[invalid=true]:border-brand data-[invalid=true]:bg-brand-soft sm:text-sm',
        expanded ? 'border-ink bg-white ring-2 ring-ink/10' : 'border-slate-200 hover:border-slate-300',
        className
      )}
    >
      <span className="min-w-0 truncate tabular-nums">{isValidDateOnly(value) ? date(value, 'medium') : '—'}</span>
      <CalendarDays className="hidden h-4 w-4 shrink-0 text-ink-secondary min-[360px]:block" aria-hidden="true" />
    </button>
  );
}
