import type { Metadata } from 'next';
import { getServerLocale } from '@/lib/i18n/server';
import { RootDocument, rootMetadata, rootViewport } from '../root-document';

export const viewport = rootViewport;

/**
 * Layout racine des pages rendues à la demande (espaces agence, admin, compte, pages liées à une référence…) :
 * la langue vient de l'en-tête posé par le proxy, ce qui rend ces pages dynamiques. Les pages publiques
 * mises en cache sont sous app/(site)/[lang], où la langue vient de l'adresse.
 */
export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await getServerLocale();
  return rootMetadata(locale);
}

export default async function AppRootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { locale } = await getServerLocale();
  return <RootDocument locale={locale}>{children}</RootDocument>;
}
