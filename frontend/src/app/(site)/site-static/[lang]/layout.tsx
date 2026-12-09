import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ALL_LOCALES, isLocale } from '@/lib/i18n/config';
import { RootDocument, rootMetadata, rootViewport } from '../../../root-document';

export const viewport = rootViewport;

/**
 * Layout racine des pages publiques pouvant être mises en cache (ISR) : la langue vient de l'adresse interne
 * /site-static/<langue>/…, pas d'un en-tête, donc la page peut être générée à l'avance. Le proxy y réécrit /cgv
 * (français) et /nl/cgv… ; les adresses visibles ne changent pas et /site-static n'est jamais servi tel quel.
 */
export const dynamicParams = false;

export function generateStaticParams() {
  return ALL_LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: LayoutProps<'/site-static/[lang]'>): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  return rootMetadata(lang);
}

export default async function SiteRootLayout({ children, params }: LayoutProps<'/site-static/[lang]'>) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  return <RootDocument locale={lang}>{children}</RootDocument>;
}
