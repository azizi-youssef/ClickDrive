import type { Metadata } from 'next';
import NotFound from './(app)/not-found';
import { RootDocument, rootMetadata } from './root-document';

/**
 * 404 des adresses qu'aucune page ne reconnaît. Avec deux layouts racine, Next ne peut plus composer ce document
 * lui-même ; la langue n'est pas connue ici : français par défaut. Les 404 déclenchées par une page (notFound())
 * gardent la langue de la requête via app/(app)/not-found.tsx.
 */
export const metadata: Metadata = { ...rootMetadata('fr'), robots: { index: false, follow: true } };

export default function GlobalNotFound() {
  return (
    <RootDocument locale="fr">
      <NotFound />
    </RootDocument>
  );
}
