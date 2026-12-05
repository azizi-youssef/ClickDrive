'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Printer, ZoomIn, ZoomOut } from 'lucide-react';
import { button } from '@/lib/design/tokens';

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200] as const;

/**
 * Affichage d'un PDF dans le lecteur du navigateur (même origine) avec navigation de page, zoom et impression.
 * Le lecteur natif est utilisé volontairement : aucune bibliothèque de rendu n'est chargée et le document ne quitte pas
 * l'application (l'adresse servie est contrôlée et jamais mise en cache).
 */
export function PdfViewerFrame({
  src,
  title,
  pageCount,
  downloadHref,
  downloadName,
  autoPrint = false,
}: {
  src: string;
  title: string;
  pageCount?: number | null;
  /** Adresse de téléchargement (pièce jointe) ; absente pour un aperçu éphémère */
  downloadHref?: string;
  downloadName?: string;
  /** Ouvre la boîte d'impression dès que le document est affiché (bouton « Imprimer le contrat ») */
  autoPrint?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [zoomIndex, setZoomIndex] = useState(2);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // 'other' : le serveur sert un autre format (Word) ou une erreur : le lecteur PDF ne peut rien afficher
  const [probed, setProbed] = useState<'checking' | 'pdf' | 'other'>('checking');
  // Aperçu local (blob:) : le format est déjà connu de l'appelant, et la politique de sécurité interdit d'y faire un fetch
  const served = src.startsWith('blob:') ? 'pdf' : probed;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const autoPrinted = useRef(false);
  const zoom = ZOOM_STEPS[zoomIndex];

  useEffect(() => {
    if (src.startsWith('blob:')) return;
    const controller = new AbortController();
    fetch(src, { credentials: 'same-origin', signal: controller.signal })
      .then((response) => {
        const type = response.headers.get('content-type') ?? '';
        void response.body?.cancel();
        setProbed(response.ok && type.includes('pdf') ? 'pdf' : 'other');
      })
      // Sonde impossible (réseau, environnement de test) : on laisse le lecteur essayer
      .catch(() => {
        if (!controller.signal.aborted) setProbed('pdf');
      });
    return () => controller.abort();
  }, [src]);
  const last = pageCount && pageCount > 0 ? pageCount : null;

  const print = () => {
    setPrintNotice(null);
    try {
      const frameWindow = frameRef.current?.contentWindow;
      if (!frameWindow) throw new Error('no-frame');
      frameWindow.focus();
      frameWindow.print();
    } catch {
      // Lecteur qui refuse l'impression depuis un cadre : ouverture dans un onglet, d'où l'impression est possible
      window.open(src, '_blank', 'noopener');
      setPrintNotice('Le document est ouvert dans un nouvel onglet : lancez l’impression depuis celui-ci.');
    }
  };

  if (served === 'other') {
    return (
      <div className="flex flex-col gap-3" role="status">
        <p className="rounded-xl bg-amber-50 px-3 py-3 text-sm text-amber-900">
          Ce contrat n’est pas disponible en PDF : il a été généré au format Word, que le navigateur ne peut pas afficher. Téléchargez-le, ouvrez-le
          dans Word ou LibreOffice, puis imprimez-le. Pour obtenir un PDF automatiquement, l’hébergeur doit configurer le convertisseur de
          documents (<code>CONTRACT_PDF_RENDERER_URL</code>).
        </p>
        {downloadHref && (
          <a className={`${button.primary} self-start`} href={downloadHref} download={downloadName}>
            <Download className="h-4 w-4" aria-hidden="true" />
            Télécharger le contrat
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2" role="toolbar" aria-label="Outils du document">
        <button type="button" className={button.secondary} onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1} aria-label="Page précédente">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="min-w-24 text-center text-sm text-ink-secondary" aria-live="polite">
          Page {page}
          {last ? ` / ${last}` : ''}
        </span>
        <button
          type="button"
          className={button.secondary}
          onClick={() => setPage((value) => (last ? Math.min(last, value + 1) : value + 1))}
          disabled={last !== null && page >= last}
          aria-label="Page suivante"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" aria-hidden="true" />
        <button type="button" className={button.secondary} onClick={() => setZoomIndex((value) => Math.max(0, value - 1))} disabled={zoomIndex === 0} aria-label="Zoom arrière">
          <ZoomOut className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="min-w-12 text-center text-sm text-ink-secondary">{zoom} %</span>
        <button
          type="button"
          className={button.secondary}
          onClick={() => setZoomIndex((value) => Math.min(ZOOM_STEPS.length - 1, value + 1))}
          disabled={zoomIndex === ZOOM_STEPS.length - 1}
          aria-label="Zoom avant"
        >
          <ZoomIn className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="flex-1" />
        <button type="button" className={button.secondary} onClick={print}>
          <Printer className="h-4 w-4" aria-hidden="true" />
          Imprimer
        </button>
        {downloadHref && (
          <a className={button.secondary} href={downloadHref} download={downloadName}>
            <Download className="h-4 w-4" aria-hidden="true" />
            Télécharger
          </a>
        )}
      </div>
      {printNotice && (
        <p role="status" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {printNotice}
        </p>
      )}
      {/* Changer de page ou de zoom recharge le lecteur : la page et le zoom sont portés par le fragment d'adresse */}
      <div className="relative">
        {!loaded && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-ink-secondary" role="status">
            Chargement du document…
          </p>
        )}
        {/* Le cadre n'est créé qu'une fois le format confirmé : un fichier Word servi en pièce jointe se téléchargerait sans rien afficher */}
        {served === 'pdf' ? (
          <iframe
            key={`${page}-${zoom}`}
            ref={frameRef}
            title={title}
            src={`${src}#page=${page}&zoom=${zoom}&toolbar=0`}
            onLoad={() => {
              setLoaded(true);
              // Une seule fois : changer de page ou de zoom recharge le cadre sans relancer l'impression
              if (autoPrint && !autoPrinted.current) {
                autoPrinted.current = true;
                print();
              }
            }}
            className="h-[72vh] w-full rounded-xl border border-slate-200 bg-slate-100"
          />
        ) : (
          <div className="h-[72vh] w-full rounded-xl border border-slate-200 bg-slate-100" aria-hidden="true" />
        )}
      </div>
      <p className="text-xs text-ink-secondary">
        Le document ne s’affiche pas ?{' '}
        <a className="font-semibold underline" href={src} target="_blank" rel="noopener">
          Ouvrez-le dans un nouvel onglet
        </a>{' '}
        ou téléchargez-le.
      </p>
    </div>
  );
}
