import type { ReactNode } from 'react';
import { MessagesScope } from '@/lib/i18n/LanguageContext';
import { pickMessages, type Namespace } from '@/lib/i18n/messages';
import { getServerLocale } from '@/lib/i18n/server';
import type { Locale } from '@/lib/i18n/config';

/**
 * Composant serveur : rend disponibles, pour les composants clients qu'il enveloppe, les espaces de
 * noms d'une page, dans la langue de la requête seulement.
 */
export async function I18nScope({
  namespaces,
  children,
  locale: forced,
}: {
  namespaces: readonly Namespace[];
  children: ReactNode;
  /** Langue imposée par la page (adresse /site-static/<langue>) : aucune lecture d'en-tête, la page reste cacheable */
  locale?: Locale;
}) {
  const locale = forced ?? (await getServerLocale()).locale;
  return <MessagesScope messages={pickMessages(locale, namespaces)}>{children}</MessagesScope>;
}
