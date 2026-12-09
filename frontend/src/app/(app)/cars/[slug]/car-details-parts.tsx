'use client';

import React, { useState } from 'react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { formatDecimal } from '@/lib/i18n/format';
import { ChevronDown, Star } from 'lucide-react';

export function SectionTitle({ id, eyebrow, title, subtitle }: { id: string; eyebrow: string; title: string; subtitle?: string }) {
  return (
    <div className="mb-5">
      <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ink-secondary">{eyebrow}</p>
      <h2 id={id} className="mt-1 text-lg font-extrabold text-ink sm:text-xl">
        {title}
      </h2>
      {subtitle && <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{subtitle}</p>}
    </div>
  );
}

export function Stars({ rating, className }: { rating: number; className?: string }) {
  const { t, locale, fmt } = useTranslation();
  const rounded = Math.round(rating);
  return (
    <span className={cn('flex items-center gap-0.5', className)} role="img" aria-label={fmt(t.car.starsAria, { rating: formatDecimal(rating, locale) })}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={cn('h-3.5 w-3.5', i <= rounded ? 'fill-amber-400 text-amber-400' : 'text-slate-300')} aria-hidden="true" />
      ))}
    </span>
  );
}

export function Disclosure({ icon: Icon, title, children }: { icon: React.ElementType; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = React.useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-13 w-full items-center gap-3 px-4 text-start text-sm font-bold text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
      >
        <Icon className="h-4.5 w-4.5 shrink-0 text-slate-400" aria-hidden="true" />
        <span className="flex-1">{title}</span>
        <ChevronDown className={cn('h-4 w-4 text-slate-400 transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!open} className="px-4 pb-4 ps-11 text-[13px] leading-relaxed text-slate-600">
        {children}
      </div>
    </div>
  );
}

export function DetailSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-canvas" role="status" aria-label={t.car.loadingVehicle}>
      <div className="h-11 border-b border-slate-200/80 bg-white" />
      <div className="mx-auto max-w-page animate-pulse px-4 pt-8 sm:px-6 lg:px-8 motion-reduce:animate-none">
        <div className="h-5 w-32 rounded bg-slate-200" />
        <div className="mt-3 h-9 w-72 max-w-full rounded bg-slate-200" />
        <div className="mt-3 h-5 w-56 rounded bg-slate-200" />
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-8">
          <div className="aspect-[16/10] rounded-2xl bg-slate-200" />
          <div className="h-[520px] rounded-2xl bg-slate-200" />
        </div>
      </div>
    </div>
  );
}
