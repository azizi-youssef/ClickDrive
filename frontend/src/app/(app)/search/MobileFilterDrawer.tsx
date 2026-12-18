'use client';

import { heading } from '@/lib/design/tokens';
import React from 'react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { useModalDialog } from '@/lib/a11y/useModalDialog';
import { usePresence } from '@/lib/ui/use-presence';
import { X } from 'lucide-react';

export function MobileFilterDrawer({
  open,
  onClose,
  resultCount,
  isMoto,
  activeCount,
  onReset,
  children,
}: {
  open: boolean;
  onClose: () => void;
  resultCount: number;
  isMoto: boolean;
  activeCount: number;
  onReset: () => void;
  children: React.ReactNode;
}) {
  // Panneau modal : focus sur « Fermer », Tab piégé, Échap, page inerte, focus rendu au bouton « Filtres »
  const dialogRef = useModalDialog<HTMLDivElement>(open, { onClose });
  const { t, plural } = useTranslation();
  const catalog = t.catalog;

  // Panneau inférieur (téléphone) : on le referme en le faisant glisser vers le bas par sa poignée / son titre.
  // Le déplacement est appliqué directement au style pour rester fluide (aucun nouveau rendu React).
  const dragRef = React.useRef<{ startY: number; offset: number } | null>(null);
  const onDragStart = (event: React.TouchEvent) => {
    if (!window.matchMedia('(max-width: 639.98px)').matches) return;
    dragRef.current = { startY: event.touches[0].clientY, offset: 0 };
  };
  const onDragMove = (event: React.TouchEvent) => {
    const drag = dragRef.current;
    const sheet = dialogRef.current;
    if (!drag || !sheet) return;
    drag.offset = Math.max(0, event.touches[0].clientY - drag.startY);
    sheet.style.transition = 'none';
    sheet.style.transform = `translateY(${drag.offset}px)`;
  };
  const onDragEnd = () => {
    const drag = dragRef.current;
    const sheet = dialogRef.current;
    dragRef.current = null;
    if (!drag || !sheet) return;
    if (drag.offset > 96) {
      onClose();
      return;
    }
    sheet.style.transition = 'transform var(--transition-duration-fast) var(--ease-sheet)';
    sheet.style.transform = '';
  };

  // Sortie animée : le panneau redescend (téléphone) ou ressort par le côté (tablette) avant d'être retiré.
  // Une feuille déjà tirée vers le bas termine sa course depuis sa position (image clé sans « from »).
  const presence = usePresence(open);

  if (!presence.mounted) return null;

  return (
    <div className="fixed inset-0 z-[60] lg:hidden" inert={presence.closing || undefined}>
      <button
        type="button"
        aria-label={catalog.closeFilters}
        tabIndex={-1}
        data-modal-backdrop
        onClick={onClose}
        className={cn(
          'absolute inset-0 bg-ink/55 backdrop-blur-[2px]',
          presence.closing ? 'motion-safe:animate-cd-fade-out' : 'motion-safe:animate-cd-fade-in'
        )}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-filters-title"
        tabIndex={-1}
        onAnimationEnd={presence.onAnimationEnd}
        className={cn(
          'absolute inset-x-0 bottom-0 flex outline-none max-h-[88dvh] flex-col rounded-t-3xl bg-white shadow-2xl sm:inset-y-0 sm:end-0 sm:start-auto sm:max-h-none sm:w-[400px] sm:rounded-none',
          presence.closing
            ? 'max-sm:motion-safe:animate-cd-sheet-down sm:motion-safe:animate-cd-drawer-out'
            : 'max-sm:motion-safe:animate-cd-sheet-up sm:motion-safe:animate-cd-drawer-in'
        )}
      >
        {/* Poignée + titre : zone de glissement (le contenu, lui, défile normalement) */}
        <div
          onTouchStart={onDragStart}
          onTouchMove={onDragMove}
          onTouchEnd={onDragEnd}
          onTouchCancel={onDragEnd}
          className="shrink-0 touch-none border-b border-slate-100 sm:touch-auto"
        >
          <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-slate-300 sm:hidden" aria-hidden="true" />
          <div className="flex items-center justify-between px-5 py-3">
            <h2 id="mobile-filters-title" className={heading.block}>
              {catalog.filters}
              {activeCount > 0 && (
                <span className="ms-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-action px-1.5 align-middle text-[11px] font-bold text-white">
                  {activeCount}
                </span>
              )}
            </h2>
            <button
              data-autofocus
              type="button"
              onClick={onClose}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              aria-label={catalog.close}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5">{children}</div>
        <div className="flex gap-3 border-t border-slate-100 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={onReset}
            disabled={activeCount === 0}
            className="h-12 flex-1 rounded-xl border border-slate-200 text-[13px] font-bold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"
          >
            {catalog.reset}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-[1.4] rounded-xl bg-action text-[13px] font-bold text-white transition-colors hover:bg-action-hover"
          >
            {plural(resultCount, isMoto ? catalog.showMoto : catalog.showCar)}
          </button>
        </div>
      </div>
    </div>
  );
}
