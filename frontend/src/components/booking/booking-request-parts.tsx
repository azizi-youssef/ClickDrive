'use client';

import React from 'react';
import { type MeetingPoint } from '@/lib/constants/meetingPoints';
import { AlertCircle, Anchor, Building2, MapPin, Pencil, Plane, Sparkles, Train } from 'lucide-react';

export function MeetingPointIcon({ point, className }: { point: MeetingPoint; className?: string }) {
  switch (point.type) {
    case 'AIRPORT':
      return <Plane className={className} aria-hidden="true" />;
    case 'PORT':
      return <Anchor className={className} aria-hidden="true" />;
    case 'AGENCY':
      return <Building2 className={className} aria-hidden="true" />;
    case 'RESORT':
      return <Sparkles className={className} aria-hidden="true" />;
    case 'TRAIN':
      return <Train className={className} aria-hidden="true" />;
    default:
      return <MapPin className={className} aria-hidden="true" />;
  }
}

export const inputClass =
  'h-12 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-[15px] font-medium text-ink placeholder:text-slate-400 transition focus:border-ink focus:outline-none focus:ring-4 focus:ring-ink/8 aria-[invalid=true]:border-brand aria-[invalid=true]:bg-brand-soft disabled:opacity-60 sm:text-sm';

export function Field({
  id,
  label,
  required,
  optional,
  optionalLabel,
  error,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  optional?: boolean;
  optionalLabel?: string;
  error?: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 flex items-baseline gap-1.5 text-[13px] font-bold text-ink">
        {label}
        {required && (
          <span className="text-accent-text" aria-hidden="true">
            *
          </span>
        )}
        {optional && <span className="text-xs font-medium text-slate-500">{optionalLabel}</span>}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 flex items-start gap-1 text-[13px] font-semibold text-action-hover">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function StepHeading({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <div>
      {/* Reçoit le focus à chaque changement d'étape (navigation clavier / lecteur d'écran) */}
      <h3 id={id} tabIndex={-1} data-step-heading className="text-lg font-extrabold text-ink outline-none sm:text-xl">
        {title}
      </h3>
      <p className="mt-1 text-sm leading-relaxed text-slate-500">{children}</p>
    </div>
  );
}

export function SummaryBlock({
  title,
  editLabel,
  onEdit,
  children,
}: {
  title: string;
  editLabel: string;
  onEdit?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 p-4 text-sm">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h4 className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{title}</h4>
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2.5 text-[13px] font-bold text-accent-text hover:bg-brand-soft"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            {editLabel}
            <span className="sr-only"> : {title}</span>
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
