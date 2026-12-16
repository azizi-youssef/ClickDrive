import type { Metadata } from 'next';
import NotFound from './(app)/not-found';
import { getMessages } from '@/lib/i18n/messages';
import { RootDocument, rootMetadata } from './root-document';

/**
 * 404 des adresses qu'aucune page ne reconnaît. Avec deux layouts racine, Next ne peut plus composer ce document
 * lui-même ; la langue n'est pas connue ici : français par défaut. Les 404 déclenchées par une page (notFound())
 * gardent la langue de la requête via app/(app)/not-found.tsx.
 */
const notFoundCopy = getMessages('fr').meta.pages.notFound;
export const metadata: Metadata = {
  ...rootMetadata('fr'),
  // Titre propre à la 404 (et non celui de l'accueil, hérité de rootMetadata)
  title: notFoundCopy.title,
  description: notFoundCopy.description,
  robots: { index: false, follow: true },
};

export default function GlobalNotFound() {
  return (
    <RootDocument locale="fr">
      <NotFound />
    </RootDocument>
  );
}
