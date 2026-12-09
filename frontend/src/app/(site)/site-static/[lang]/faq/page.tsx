import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isLocale } from '@/lib/i18n/config';
import { getMessages } from '@/lib/i18n/messages';
import React from 'react';
import { FaqClient } from './FaqClient';
import { localizeFaq } from './faq-data';
import { localizedPageMetadata } from '@/lib/i18n/server';
import { I18nScope } from '@/components/i18n/I18nScope';

/**
 * Page statique par langue. `revalidate = 3600` est un PLAFOND : le pied de page (RootDocument → getFooterCategories)
 * lit le catalogue public, mis en cache 20 s et étiqueté `public-catalog`. Next retient le délai le plus court, donc la page est
 * régénérée au plus toutes les 20 s en cas de visite (une lecture de cache, pas de base), et immédiatement après une modification
 * du catalogue (invalidatePublicCatalog). Le texte juridique, lui, ne change qu'au déploiement.
 */
export const revalidate = 3600;

export async function generateMetadata({ params }: PageProps<'/site-static/[lang]/faq'>): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  return localizedPageMetadata('faq', '/faq', {}, lang);
}

export default async function FaqPage({ params }: PageProps<'/site-static/[lang]/faq'>) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  // Données structurées FAQPage : mêmes questions/réponses que la page, dans sa langue
  const t = getMessages(lang);
  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: localizeFaq(t.faq).items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd).replace(/</g, '\\u003c') }}
      />
      <I18nScope namespaces={['faq']} locale={lang}>
        <FaqClient />
      </I18nScope>
    </>
  );
}
