import React from 'react';
import Image from 'next/image';
import Link from '@/components/i18n/LocalizedLink';
import { notFound } from 'next/navigation';
import { Metadata } from 'next';
import { ALL_SEO_SLUGS, getLandingPage } from '@/lib/seo/landingPages';
import { getPublicCatalog } from '@/lib/services/public-catalog.service';
import { vehicleTypeOf } from '@/lib/vehicles/kind';
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo/structured-data';
import { VehicleCard } from '@/components/cars/VehicleCard';
import { AgencyCard } from '@/components/agencies/AgencyCard';
import { I18nScope } from '@/components/i18n/I18nScope';
import { getTranslations, localizedAlternates } from '@/lib/i18n/server';
import { localizeHref } from '@/lib/i18n/routing';
import { formatMoney, interpolate, plural } from '@/lib/i18n/format';
import {
  HelpCircle,
  ChevronRight,
  ChevronDown,
  ArrowRight,
} from 'lucide-react';
import { absoluteUrl } from '@/config/site';

/**
 * Une adresse par langue : le proxy réécrit /nl/auto-huren-nador vers /location-voiture-nador et
 * transmet la langue ; le paramètre reçu ici est donc toujours le slug français.
 */
interface PageProps {
  params: Promise<{ seoSlug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { seoSlug } = await params;
  const { locale, t } = await getTranslations();
  const page = getLandingPage(seoSlug, locale);
  if (!page) return {};

  return {
    // Titre complet (60 caractères au plus) : pas de suffixe de modèle, pas de « ClickDrive » répété
    title: { absolute: page.title },
    description: page.metaDescription,
    keywords: page.keywords,
    alternates: await localizedAlternates(`/${page.slug}`),
    openGraph: {
      title: page.title,
      description: page.metaDescription,
      url: absoluteUrl(localizeHref(`/${page.slug}`, locale)),
      siteName: 'ClickDrive Nador',
      locale: t.meta.ogLocale,
      type: 'website',
    },
  };
}

export default async function SeoLandingPage({ params }: PageProps) {
  const { seoSlug } = await params;
  const { locale, t } = await getTranslations();
  const copy = t.seo;
  const pageData = getLandingPage(seoSlug, locale);

  if (!pageData) {
    notFound();
  }
  const pageHref = localizeHref(`/${pageData.slug}`, locale);

  // Le contenu éditorial reste servi même si le catalogue est momentanément
  // inaccessible (build CI sans Supabase, panne).
  // Catalogue public mis en cache 20 s (et vidé à chaque modification) (projection publique : ni plaque, ni documents, ni e-mail d'agence)
  const catalog = await getPublicCatalog();
  const allVehicles = catalog?.vehicles ?? [];
  const agencies = catalog?.agencies ?? [];
  let vehicles = allVehicles.filter((v) => vehicleTypeOf(v) === (pageData.vehicleType ?? 'CAR'));

  if (pageData.filterCategory) {
    vehicles = vehicles.filter(
      (v) => v.category.toLowerCase() === pageData.filterCategory!.toLowerCase()
    );
  }

  if (pageData.filterTransmission) {
    vehicles = vehicles.filter((v) => v.transmission === pageData.filterTransmission);
  }

  // Tarifs semaine / mois mis en avant : les véhicules qui en proposent d'abord
  if (pageData.highlightLongStay) {
    const longStay = (v: (typeof vehicles)[number]) => Number(v.weekly_price) > 0 || Number(v.monthly_price) > 0;
    vehicles = [...vehicles].sort((a, b) => Number(longStay(b)) - Number(longStay(a)));
  }

  // Faits calculés sur le catalogue réel (aucun chiffre écrit à la main)
  const agencyIds = new Set(vehicles.map((v) => v.agency_id));
  const zoneAgencies = agencies.filter((agency) => agencyIds.has(agency.id)).slice(0, 6);
  const minPrice = vehicles.length > 0 ? Math.min(...vehicles.map((v) => Number(v.daily_price))) : null;
  const longStayCount = vehicles.filter((v) => Number(v.weekly_price) > 0 || Number(v.monthly_price) > 0).length;
  const catalogFacts =
    vehicles.length > 0 && minPrice !== null
      ? interpolate(copy.facts, {
          vehicles: plural(locale, vehicles.length, pageData.vehicleType === 'MOTORCYCLE' ? copy.twoWheelers : copy.vehicles),
          agencies: plural(locale, agencyIds.size, copy.atAgencies),
          from: interpolate(copy.fromPrice, { price: formatMoney(minPrice, locale) }),
        })
      : null;

  // Données structurées : fil d'Ariane et FAQ (l'organisation est décrite une seule fois, dans le layout)
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      breadcrumbJsonLd([
        { name: copy.home, path: localizeHref('/', locale) },
        { name: pageData.zoneType === 'guide' ? copy.guides : copy.carRental, path: localizeHref('/search', locale) },
        { name: pageData.zoneName, path: pageHref },
      ]),
      {
        '@type': 'ItemList',
        '@id': `${absoluteUrl(pageHref)}#vehicles`,
        itemListElement: vehicles.slice(0, 12).map((car, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: absoluteUrl(localizeHref(`/cars/${encodeURIComponent(car.slug)}`, locale)),
          name: `${car.brand} ${car.model} ${car.year}`,
        })),
      },
      {
        '@type': 'FAQPage',
        '@id': `${absoluteUrl(pageHref)}#faq`,
        inLanguage: locale,
        mainEntity: pageData.faqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: faq.answer,
          },
        })),
      },
    ],
  };

  return (
    <>
      {/* Inject Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }}
      />

      <div className="bg-slate-50 min-h-screen">
        {/* Breadcrumb Navigation */}
        <div className="bg-white border-b border-slate-200 py-3">
          <div className="page-container">
            <nav aria-label={copy.breadcrumbAria} className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-medium">
              <Link href="/" className="inline-flex min-h-11 items-center hover:text-slate-900 sm:min-h-0">{copy.home}</Link>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 rtl:rotate-180" />
              <Link href="/search" className="inline-flex min-h-11 items-center hover:text-slate-900 sm:min-h-0">{copy.carRental}</Link>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 rtl:rotate-180" />
              <span className="text-slate-900 font-semibold">{pageData.zoneName}</span>
            </nav>
          </div>
        </div>

        {/* Hero Section */}
        <section className="relative isolate overflow-hidden bg-gradient-to-b from-ink via-slate-900 to-ink text-white py-8 sm:py-10 lg:py-12">
          {pageData.heroImage ? (
            <>
              <Image
                src={pageData.heroImage}
                alt={pageData.zoneName}
                fill
                priority
                sizes="100vw"
                className="-z-20 object-cover object-center"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 -z-10 bg-linear-to-r from-[#05080D]/90 via-[#05080D]/75 to-[#05080D]/50 rtl:bg-linear-to-l"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 -z-10 bg-linear-to-t from-[#05080D]/80 via-transparent to-[#05080D]/30"
              />
            </>
          ) : (
            <div className="absolute inset-0 opacity-10 bg-[radial-gradient(#ffffff_1px,transparent_1px)] [background-size:16px_16px] pointer-events-none" />
          )}

          <div className="page-container relative z-10">
            <div className="max-w-3xl">
              <h1 className="text-display">
                {pageData.h1}
              </h1>

              <p className="mt-4 text-base sm:text-lg text-slate-300 leading-relaxed">
                {pageData.introText}
              </p>

              <Link
                href="/search"
                className="mt-8 inline-flex h-12 items-center gap-2 rounded-xl bg-brand px-6 text-sm font-bold text-white shadow-lg transition-colors hover:bg-brand/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {copy.ctaRequest}
                <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </section>

        {/* Guides : contenu éditorial */}
        {pageData.sections && pageData.sections.length > 0 && (
          <section className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 sm:pt-14 lg:pt-16">
            <h2 className="text-2xl font-bold text-slate-900">{pageData.introTitle}</h2>
            <div className="mt-6 space-y-8">
              {pageData.sections.map((section) => (
                <div key={section.title}>
                  <h3 className="text-lg font-bold text-slate-900">{section.title}</h3>
                  {section.paragraphs.map((paragraph) => (
                    <p key={paragraph.slice(0, 40)} className="mt-2 text-[15px] leading-7 text-slate-700">
                      {paragraph}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Vehicles Section */}
        <section className="page-container section-y">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between mb-8 gap-4">
            <div>
              <span className="text-xs font-bold text-accent-text tracking-wider uppercase">
                {copy.catalogEyebrow}
              </span>
              <h2 className="text-2xl font-bold text-slate-900 mt-1">
                {pageData.zoneType === 'guide' ? copy.vehiclesTitleGuide : interpolate(copy.vehiclesTitle, { zone: pageData.zoneName })}
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                {catalogFacts ? `${catalogFacts}.` : copy.noVehicles}
                {pageData.highlightLongStay && longStayCount > 0 ? ` ${plural(locale, longStayCount, copy.longStay)}` : ''}
                {' '}{copy.datesHint}
              </p>
            </div>
            <Link
              href="/search"
              className="inline-flex min-h-11 items-center gap-2 self-start text-sm font-semibold text-accent-text hover:underline sm:min-h-0 sm:self-auto"
            >
              {copy.seeAll}
              <ArrowRight className="w-4 h-4 rtl:rotate-180" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {vehicles.map((car, idx) => (
              <VehicleCard key={car.id} vehicle={car} priority={idx === 0} />
            ))}
          </div>
        </section>

        {/* Partner Agencies in Zone */}
        <section className="bg-white section-y border-y border-slate-200">
          <div className="page-container">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <h2 className="text-2xl font-bold text-slate-900">
                {copy.agenciesTitle}
              </h2>
              <p className="text-sm text-slate-600 mt-2">
                {copy.agenciesText}
              </p>
            </div>

            <I18nScope namespaces={['agencies']}>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {zoneAgencies.map((agency) => (
                  <AgencyCard key={agency.id} agency={agency} />
                ))}
              </div>
            </I18nScope>
          </div>
        </section>

        {/* SEO FAQ Section */}
        <section className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 section-y">
          <div className="text-center mb-10">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-red-50 text-accent-text mb-3">
              <HelpCircle className="w-6 h-6" />
            </div>
            <h2 className="text-2xl font-bold text-slate-900">
              {interpolate(copy.faqTitle, { zone: pageData.zoneName })}
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              {copy.faqSubtitle}
            </p>
          </div>

          <div className="space-y-4">
            {pageData.faqs.map((faq, idx) => (
              <details
                key={idx}
                open={idx === 0}
                className="group bg-white rounded-xl border border-slate-200 shadow-sm transition hover:border-slate-300"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl p-5 outline-none focus-visible:ring-2 focus-visible:ring-brand [&::-webkit-details-marker]:hidden">
                  <h3 className="text-base font-bold text-slate-900">{faq.question}</h3>
                  <ChevronDown className="h-5 w-5 shrink-0 text-slate-500 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                </summary>
                <p className="px-5 pb-5 text-sm text-slate-600 leading-relaxed">{faq.answer}</p>
              </details>
            ))}
          </div>
        </section>

        {/* Other Local Destinations Cross-links */}
        <section className="bg-slate-100 section-y border-t border-slate-200">
          <div className="page-container">
            <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-4">
              {copy.otherPages}
            </p>
            <div className="flex flex-wrap gap-2 text-xs">
              {ALL_SEO_SLUGS.filter((s) => s !== pageData.slug).map((slug) => {
                const item = getLandingPage(slug, locale);
                if (!item) return null;
                return (
                  <Link
                    key={slug}
                    href={`/${slug}`}
                    className="inline-flex min-h-11 items-center bg-white hover:bg-blue-50 text-slate-700 hover:text-accent-text px-3 py-2 rounded-lg sm:min-h-0 border border-slate-200 font-medium transition"
                  >
                    {item.zoneName}
                  </Link>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
