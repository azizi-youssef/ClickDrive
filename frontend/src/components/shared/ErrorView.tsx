'use client';

import { heading } from '@/lib/design/tokens';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { RotateCcw, TriangleAlert } from 'lucide-react';
import Link from '@/components/i18n/LocalizedLink';
import { buttonClasses } from '@/components/ui/Button';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { delocalizeHref } from '@/lib/i18n/routing';

/**
 * Écran d'erreur de rendu (error.tsx des deux groupes de routes) : message traduit, « Réessayer » qui relance la récupération et le rendu
 * du segment, retour à l'accueil, et la référence technique (`digest`) à communiquer au support. Rien de technique
 * n'est affiché d'autre : le détail reste dans les journaux du serveur.
 */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  const c = t.common;
  // Les interfaces agence/admin et la connexion n'ont pas de <main> d'AppShell : l'écran d'erreur le fournit alors
  const rawPath = usePathname();
  const path = rawPath ? delocalizeHref(rawPath) : '';
  const ownsMain = path.startsWith('/admin') || (path.startsWith('/agency') && !path.startsWith('/agency/join')) || path === '/login';
  const Root = ownsMain ? 'main' : 'div';

  // Une erreur levée côté client peut ne pas être un Error : on ne lit `digest` qu'après vérification
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <Root className="page-container flex min-h-[60vh] flex-col items-center justify-center py-16 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-danger-soft text-danger">
        <TriangleAlert aria-hidden="true" className="h-6 w-6" />
      </div>
      <h1 role="alert" className={`mt-5 ${heading.page}`}>
        {c.errorTitle}
      </h1>
      <p className="mt-3 max-w-md text-body text-ink-tertiary">{c.errorDescription}</p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <button type="button" onClick={() => retry()} className={buttonClasses({ variant: 'primary', size: 'lg' })}>
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          {c.retry}
        </button>
        <Link href="/" className={buttonClasses({ variant: 'secondary', size: 'lg' })}>
          {c.backToHome}
        </Link>
      </div>
      {digest ? (
        <p className="mt-6 text-xs text-ink-tertiary">
          {c.errorReference} : <span className="font-mono">{digest}</span>
        </p>
      ) : null}
    </Root>
  );
}
