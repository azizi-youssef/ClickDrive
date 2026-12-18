'use client';

import { heading } from '@/lib/design/tokens';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from '@/components/i18n/LocalizedLink';
import Image from 'next/image';
import { SearchBar } from '@/components/search/SearchBar';
import { VehicleCard } from '@/components/cars/VehicleCard';
import { useRealtimeRefresh } from '@/lib/supabase/realtime';
import { PUBLIC_POLL_JITTER } from '@/lib/supabase/public-polling';
import type { Vehicle } from '@/types';
import { isMotorcycle } from '@/lib/vehicles/kind';
import { useVehiclesAvailability } from '@/lib/hooks/useVehiclesAvailability';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { formatNumber } from '@/lib/i18n/format';
import { categoryLabel, locationLabel } from '@/lib/i18n/labels';
import { supportHoursSummary } from '@/lib/constants/contact';
import { featuredPickupLocations, type LocationId, type PickupLocation } from '@/data/locations';
import { GsapReveal } from '@/components/ui/react-bits';
import { StyleExplorer } from '@/components/home/StyleExplorer';
import type { RentalPeriod } from '@/lib/utils/date-only';
import { calculateRentalDays } from '@/lib/utils/pricing';
import { cn } from '@/lib/utils';

/**
 * L'accueil présente au moins 18 voitures (6 rangées de 3) sur tablette et ordinateur,
 * 18 aussi sur téléphone, en carrousel horizontal. Le reste est à un clic, filtre conservé.
 */
/* Sélection de l'accueil : 9 cartes (3 rangées de 3 sur ordinateur, carrousel de 9 sur mobile) ; en tablette (2 colonnes),
   seules les 6 premières sont affichées : à 9 cartes la page atteignait ~9 700 px à 768 px. « Voir tout » mène au catalogue. */
const FEATURED_LIMIT = 9;
const TABLET_FEATURED_LIMIT = 6;

import {
  AlertCircle,
  ArrowRight,
  Motorbike,
  Car,
  Clock3,
  FileText,
  MapPin,
  Plane,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';


export function HomeClient({
  initialVehicles,
  initialAgencyCount,
}: {
  /** Préchargés côté serveur (null si indisponibles : chargement côté navigateur) */
  initialVehicles: Vehicle[] | null;
  /** Nombre d'agences publiées : seule donnée d'agence affichée (bandeau de confiance) */
  initialAgencyCount: number | null;
}) {
  const { t, locale, plural, fmt } = useTranslation();
  const home = t.home;
  const preloaded = initialVehicles !== null && initialAgencyCount !== null;
  const [vehicles, setVehicles] = useState<Vehicle[]>(initialVehicles ?? []);
  const [totalAgencies, setTotalAgencies] = useState<number>(initialAgencyCount ?? 0);
  const [dataLoaded, setDataLoaded] = useState(preloaded);
  const [hasError, setHasError] = useState(false);
  // Filtres rapides section véhicules
  const [vehicleFilter, setVehicleFilter] = useState<string>('Tous');
  // Budget max filtre (0 = pas de limite)
  const [budgetMax, setBudgetMax] = useState<number>(0);
  // Dates du moteur de recherche (seule source de dates de la page) : total estimé sur les cartes
  // et période transmise à la fiche véhicule
  const [period, setPeriod] = useState<RentalPeriod | null>(null);
  const selectedDays = period ? calculateRentalDays(period.startDate, period.endDate) : 0;

  const load = useCallback(async () => {
    setHasError(false);
    try {
      const [vRes, aRes] = await Promise.all([
        fetch('/api/vehicles', { next: { revalidate: 60 } } as RequestInit).then((r) => r.json()),
        fetch('/api/agencies', { next: { revalidate: 60 } } as RequestInit).then((r) => r.json()),
      ]);

      if (vRes?.success && Array.isArray(vRes.data)) {
        setVehicles(vRes.data);
      } else {
        setHasError(true);
      }

      if (aRes?.success && Array.isArray(aRes.data)) {
        setTotalAgencies(aRes.data.length);
      } else {
        setHasError(true);
      }
    } catch (err) {
      console.warn('Error loading home data:', err);
      setHasError(true);
    } finally {
      setDataLoaded(true);
    }
  }, []);

  // Données déjà rendues côté serveur : pas de second chargement ; le rafraîchissement périodique reste actif
  useEffect(() => {
    if (!preloaded) queueMicrotask(() => void load());
  }, [load, preloaded]);


  // Catégories réellement présentes, proposées dans la recherche du hero
  const heroCategories = useMemo(
    () => [...new Set(vehicles.map((vehicle) => vehicle.category).filter(Boolean))] as string[],
    [vehicles]
  );

  // Accueil public : pas de WebSocket Supabase (catalogue déjà mis en cache 60 s côté serveur) ;
  // rafraîchissement toutes les 60 s et au retour sur l'onglet
  useRealtimeRefresh({
    tables: ['vehicles', 'agencies', 'bookings'],
    onRefresh: load,
    pollingIntervalMs: 60_000,
    pollingJitter: PUBLIC_POLL_JITTER,
    realtime: false,
  });

  // Voitures et motos présentées séparément
  const carVehicles = vehicles.filter((v) => !isMotorcycle(v));
  const motoVehicles = vehicles.filter((v) => isMotorcycle(v));

  // Tri : disponibles d'abord, puis prix croissant
  const byAvailabilityThenPrice = (a: Vehicle, b: Vehicle) => {
    const aAvail = a.status === 'AVAILABLE' ? 0 : 1;
    const bAvail = b.status === 'AVAILABLE' ? 0 : 1;
    if (aAvail !== bAvail) return aAvail - bAvail;
    return a.daily_price - b.daily_price;
  };
  const sortedVehicles = [...carVehicles].sort(byAvailabilityThenPrice);
  const featuredMotos = [...motoVehicles].sort(byAvailabilityThenPrice).slice(0, 3);

  // Filtre catégorie + budget (voitures)
  const featuredVehicles = sortedVehicles.filter((v) => {
    const categoryMatch =
      vehicleFilter === 'Tous'
        ? true
        : vehicleFilter === 'Automatique'
          ? v.transmission === 'AUTOMATIC'
          : vehicleFilter === '7 places'
            ? (v.seats ?? 0) >= 7
            : v.category === vehicleFilter;
    const budgetMatch = budgetMax === 0 || v.daily_price <= budgetMax;
    return categoryMatch && budgetMatch;
  });
  const visibleVehicles = featuredVehicles.slice(0, FEATURED_LIMIT);
  // Disponibilité des cartes affichées sur les dates de la barre de recherche (par défaut comprises : ce sont
  // les dates dont le total figure sur les cartes). Une requête légère, identifiants et booléens, mise en cache
  // 30 s côté réseau : les visiteurs d'un même jour partagent la réponse.
  const datesAvailability = useVehiclesAvailability(
    [...visibleVehicles, ...featuredMotos].map((vehicle) => vehicle.id),
    period
  );
  const availabilityOn = (id: string): 'available' | 'unavailable' | undefined =>
    datesAvailability && id in datesAvailability ? (datesAvailability[id] ? 'available' : 'unavailable') : undefined;
  const overflowsDesktop = featuredVehicles.length > FEATURED_LIMIT;
  const overflowsTablet = featuredVehicles.length > TABLET_FEATURED_LIMIT;
  // Lien « voir tout » : catégorie réelle et dates reprises (le catalogue ne lit ni boîte, ni places, ni budget dans l'URL)
  const catalogHref = (() => {
    const query = new URLSearchParams();
    if (vehicleFilter !== 'Tous' && !['Automatique', '7 places'].includes(vehicleFilter)) query.set('category', vehicleFilter);
    if (period) {
      query.set('startDate', period.startDate);
      query.set('endDate', period.endDate);
    }
    const text = query.toString();
    return text ? `/search?${text}` : '/search';
  })();

  // Filtres pratiques (chips — cumulables avec catégorie)
  // N'apparaissent que si le catalogue contient au moins un véhicule correspondant
  // Compteur affiché comme sur les catégories (« Automatique (6) »)
  const automaticCount = carVehicles.filter((v) => v.transmission === 'AUTOMATIC').length;
  const sevenSeatsCount = carVehicles.filter((v) => (v.seats ?? 0) >= 7).length;
  const practicalFilters = [
    automaticCount > 0 && { value: 'Automatique', label: home.featured.automatic, key: 'automatic', count: automaticCount, active: vehicleFilter === 'Automatique' },
    sevenSeatsCount > 0 && { value: '7 places', label: home.featured.sevenSeats, key: '7places', count: sevenSeatsCount, active: vehicleFilter === '7 places' },
  ].filter(Boolean) as { value: string; label: string; key: string; count: number; active: boolean }[];

  // Puces de catégories : uniquement celles présentes, de la plus fournie à la moins fournie
  const categoryChips = [
    'Tous',
    ...[...new Set(carVehicles.map((v) => v.category).filter(Boolean) as string[])].sort(
      (a, b) => carVehicles.filter((v) => v.category === b).length - carVehicles.filter((v) => v.category === a).length
    ),
  ];

  // Lieux mis en avant (src/data/locations.ts) : libellés normalisés, lien vers le catalogue avec le lieu choisi
  const DESTINATION_TAGS: Partial<Record<LocationId, string>> = {
    'aeroport-nador': home.destinations.popular,
    'port-beni-ansar': home.destinations.portTag,
  };
  const destinations = featuredPickupLocations()
    .filter((location): location is PickupLocation & { image: string } => Boolean(location.image))
    .map((location) => ({
      id: location.id,
      name: locationLabel(t, location.value),
      href: `/search?location=${encodeURIComponent(location.value)}`,
      image: location.image,
      icon: location.kind === 'AIRPORT' ? Plane : MapPin,
      tag: DESTINATION_TAGS[location.id] ?? null,
    }));

  // Bande de confiance unifiée, cohérente et lisible sur tous les écrans
  const unifiedTrustItems = [
    {
      icon: ShieldCheck,
      title: dataLoaded && totalAgencies > 0 ? plural(totalAgencies, home.trust.agenciesCount) : home.trust.agenciesAudited,
      description: home.trust.agenciesDesc,
    },
    {
      icon: FileText,
      title: home.trust.freeTitle,
      description: home.trust.freeDesc,
    },
    {
      icon: MapPin,
      title: home.trust.pickupTitle,
      description: home.trust.pickupDesc,
    },
    {
      icon: Clock3,
      title: home.trust.supportTitle,
      // Horaires lus dans config/site.ts, mis en forme dans la langue de la page
      description: fmt(home.trust.supportDesc, { hours: supportHoursSummary(locale) }),
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">

      {/* ================================================================
          HERO — Contenu affiché dès le premier rendu (aucun fondu bloquant),
          recherche immédiatement utilisable
      ================================================================= */}
      <section className="relative isolate overflow-hidden bg-[#070B12] text-white lg:flex lg:min-h-[min(calc(100svh-7.9rem),64rem)] lg:flex-col lg:justify-center">
        {/* Photo d'ambiance : texte alternatif descriptif, chargée en priorité (élément LCP) */}
        <Image
          src="/hero-nador.png"
          alt={home.heroImageAlt}
          fill
          priority
          fetchPriority="high"
          sizes="100vw"
          className="-z-20 object-cover object-[70%_center]"
        />
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-r from-[#05080D]/80 via-[#05080D]/60 to-[#05080D]/35 sm:via-[#05080D]/50 sm:to-[#05080D]/8 rtl:bg-linear-to-l" />
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-t from-[#05080D] via-transparent to-transparent" />

        <div className="page-container pb-8 pt-6 sm:pb-12 sm:pt-12 lg:pb-16 lg:pt-16">
          <h1 className="max-w-3xl text-balance text-display text-white">
            {t.hero.titleLead} {t.hero.titleAccent}
          </h1>

          {/* Masqué sur les petits téléphones (≤ 720 px de haut) pour garder « Rechercher » visible au chargement */}
          <p className="mt-3 max-w-2xl text-[15px] leading-6 text-slate-200 max-sm:[@media(max-height:720px)]:hidden sm:mt-4 sm:text-base sm:leading-7 sm:text-slate-300">
            {t.hero.subtitle}
          </p>

          {/* Formulaire de recherche — visible et utilisable dès l'ouverture */}
          {/* id lu par l'en-tête : son bouton « Rechercher » reste neutre tant que ce formulaire est visible */}
          <div id="hero-search" className="mt-5 max-w-5xl sm:mt-7">
            <SearchBar categories={heroCategories} onPeriodChange={setPeriod} />
          </div>

          {/* Liens secondaires. La réassurance (agences vérifiées, aéroport/port) est portée par la barre
              supérieure et la bande de confiance juste en dessous : pas de troisième répétition ici. */}
          <div className="mt-3 max-w-5xl text-[13px] sm:mt-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <Link
                href="/about"
                className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/90 underline-offset-4 transition-colors hover:text-white hover:underline"
              >
                {t.hero.howItWorks}
                <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
              </Link>
              <Link
                href="/agency/join"
                className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/85 underline-offset-4 transition-colors hover:text-white hover:underline"
              >
                {t.hero.ctaAgency}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================
          BANDE DE CONFIANCE UNIQUE — Fusionnée, lisible et factuelle
      ================================================================= */}
      <section className="border-b border-slate-200 bg-white">
        <div className="page-container py-4 sm:py-8">
          {/* Téléphone : grille 2 × 2, titres seuls (la bande tenait ~400 px en pile) ; détails à partir de 640 px */}
          <GsapReveal
            stagger
            className="grid grid-cols-2 gap-x-3 gap-y-3.5 sm:gap-6 lg:grid-cols-4 lg:gap-x-0 lg:divide-x lg:divide-slate-100"
          >
            {unifiedTrustItems.map((item) => {
              const Icon = item.icon;
              return (
                // Marge des deux côtés du séparateur (le texte ne touche plus le filet vertical)
                <div key={item.title} className="flex items-center gap-2.5 sm:items-start sm:gap-3.5 lg:px-6 lg:first:ps-0 lg:last:pe-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-ink text-white shadow-xs sm:h-11 sm:w-11">
                    <Icon className="h-4.5 w-4.5 text-brand sm:h-5 sm:w-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-bold leading-snug text-slate-900 min-[375px]:text-sm">
                      {item.title}
                    </p>
                    <p className="mt-1 hidden text-xs leading-relaxed text-slate-600 sm:block">
                      {item.description}
                    </p>
                  </div>
                </div>
              );
            })}
          </GsapReveal>
        </div>
      </section>

      {/* Catégories réellement proposées (voitures / motos) — composant dédié */}
      <StyleExplorer vehicles={vehicles} loading={!dataLoaded} />

      {/* ================================================================
          FEATURED VEHICLES — Distinction nette entre erreur et absence
      ================================================================= */}
      <section className="bg-white section-y">
        <div className="page-container">
          {/* En-tête section */}
          <div className="mb-5 flex items-end justify-between sm:mb-6">
            <div>
              <p className="section-header-eyebrow">
                <span className="h-3 w-3 rounded-full bg-brand" />
                {home.featured.eyebrow}
              </p>
              <h2 className="text-h2 text-slate-950">
                {home.featured.title}
              </h2>
              <p className="mt-2 text-sm text-slate-500">
                {home.featured.subtitle}
              </p>
            </div>
            <Link
              href="/search"
              className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm transition hover:border-brand/30 hover:text-accent-text hover:shadow-md sm:flex"
            >
              {home.featured.exploreAll} <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          {/* ── Chips filtres rapides ───────────────────────────────────────── */}
          {/* Téléphone : une seule ligne qui défile (la pastille coupée au bord invite à glisser) ;
              à partir de 640 px : retour à la ligne */}
          <div
            className="mb-5 flex items-center gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:scrollbar-none max-sm:*:shrink-0 sm:mb-6 sm:flex-wrap"
            role="group"
            aria-label={home.featured.filterAria}
          >
            {categoryChips.map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setVehicleFilter(filter)}
                aria-pressed={vehicleFilter === filter}
                className={
                  vehicleFilter === filter
                    ? 'whitespace-nowrap rounded-full px-4 py-2 text-xs font-bold bg-ink text-white shadow-sm transition min-h-11'
                    : 'whitespace-nowrap rounded-full px-4 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50 transition min-h-11'
                }
              >
                {filter === 'Tous' ? home.featured.all : categoryLabel(t, filter)}
                {filter !== 'Tous' && (
                  <span className="ml-1.5 opacity-80">
                    ({carVehicles.filter((v) => v.category === filter).length})
                  </span>
                )}
              </button>
            ))}
            {/* Filtres pratiques (boîte, places) : ils filtrent cette liste, donc ils sont ici */}
            {practicalFilters.length > 0 && (
              <span className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" aria-hidden="true" />
            )}
            {practicalFilters.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setVehicleFilter(f.active ? 'Tous' : f.value)}
                aria-pressed={f.active}
                className={
                  f.active
                    ? 'whitespace-nowrap rounded-full px-4 py-2 text-xs font-bold bg-ink text-white shadow-sm transition min-h-11'
                    : 'whitespace-nowrap rounded-full px-4 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50 transition min-h-11'
                }
              >
                {f.label}
                <span className="ml-1.5 opacity-80">({f.count})</span>
              </button>
            ))}
            <div className="flex items-center gap-1.5 sm:ml-auto">
              <label htmlFor="budget-max" className="text-xs font-semibold text-slate-600 shrink-0">
                {home.featured.budget}
              </label>
              <select
                id="budget-max"
                value={budgetMax}
                onChange={(e) => setBudgetMax(Number(e.target.value))}
                className="rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-ink transition min-h-11 cursor-pointer"
                aria-label={home.featured.budgetAria}
              >
                <option value={0}>{home.featured.allBudgets}</option>
                {[300, 500, 800, 1200].map((amount) => (
                  <option key={amount} value={amount}>
                    {fmt(home.featured.upTo, { amount: formatNumber(amount, locale) })}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* État d'erreur technique explicite */}
          {hasError ? (
            <div className="flex flex-col items-center justify-center rounded-3xl border border-red-200 bg-red-50/60 p-8 text-center sm:p-12">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-red-100 text-red-600">
                <AlertCircle className="h-6 w-6" />
              </div>
              <h3 className={heading.block}>{home.featured.errorTitle}</h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-600">
                {home.featured.errorText}
              </p>
              <button
                type="button"
                onClick={() => { setDataLoaded(false); void load(); }}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-xs font-bold text-white transition hover:bg-slate-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {home.featured.retry}
              </button>
            </div>
          ) : !dataLoaded ? (
            /* Chargement skeleton */
            <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="skeleton h-80 rounded-2xl" />
              ))}
            </div>
          ) : featuredVehicles.length === 0 ? (
            /* Absence réelle de données (plateforme en cours de déploiement) */
            <div className="flex flex-col items-center justify-center rounded-3xl border border-slate-200 bg-[#F6F5F1] p-10 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-sm">
                <Car className="h-6 w-6 text-slate-400" />
              </div>
              <h3 className={heading.block}>{home.featured.emptyTitle}</h3>
              <p className="mt-1.5 max-w-md text-xs leading-5 text-slate-500">
                {home.featured.emptyText}
              </p>
              <Link href="/search" className="mt-5 inline-flex items-center gap-2 rounded-xl bg-ink px-5 py-2.5 text-xs font-bold text-white transition hover:bg-slate-800">
                <Search className="h-3.5 w-3.5" />
                {home.featured.emptyCta}
              </Link>
            </div>
          ) : (
            /* Sélection plafonnée (voir FEATURED_LIMIT) ; en mobile : carrousel horizontal aimanté (9 cartes max) */
            <div className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 scrollbar-none sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-6 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-3 max-sm:*:w-[82vw] max-sm:*:max-w-sm max-sm:*:shrink-0 max-sm:*:snap-start">
              {visibleVehicles.map((vehicle, index) => (
                <VehicleCard
                  key={vehicle.id}
                  vehicle={vehicle}
                  priority={index < 3}
                  selectedDays={selectedDays > 0 ? selectedDays : undefined}
                  period={period ?? undefined}
                  datesAvailability={availabilityOn(vehicle.id)}
                  className={index >= TABLET_FEATURED_LIMIT ? 'sm:max-lg:hidden' : undefined}
                />
              ))}
            </div>
          )}

          {/* Suite de la sélection : nombre réel de voitures du filtre actif ; sur ordinateur, seulement s'il en reste */}
          {dataLoaded && !hasError && featuredVehicles.length > 0 && (
            <div className={cn('mt-8 flex justify-center', !overflowsTablet && 'sm:max-lg:hidden', !overflowsDesktop && 'lg:hidden')}>
              <Link href={catalogHref} className="btn-primary px-5 py-3 text-sm">
                {overflowsTablet ? plural(featuredVehicles.length, home.featured.seeCount) : home.featured.seeAllCars}
                <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* ================================================================
          MOTOS — Section distincte, affichée seulement si des motos sont publiées
      ================================================================= */}
      {dataLoaded && !hasError && featuredMotos.length > 0 && (
        <section aria-labelledby="home-motos-title" className="border-t border-slate-200 bg-canvas section-y">
          <div className="page-container">
            <div className="mb-5 flex items-end justify-between gap-4 sm:mb-6">
              <div>
                <p className="section-header-eyebrow">
                  <Motorbike className="h-3.5 w-3.5" aria-hidden="true" />
                  {home.motos.eyebrow}
                </p>
                <h2 id="home-motos-title" className="text-h2 text-slate-950">
                  {home.motos.title}
                </h2>
                <p className="mt-2 text-sm text-ink-secondary">
                  {plural(motoVehicles.length, home.motos.subtitle)}
                </p>
              </div>
              <Link
                href="/motos"
                className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm transition hover:border-brand/30 hover:text-accent-text hover:shadow-md sm:flex"
              >
                {home.motos.allMotos} <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
            <div className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 scrollbar-none sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-6 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-3 max-sm:*:w-[82vw] max-sm:*:max-w-sm max-sm:*:shrink-0 max-sm:*:snap-start">
              {featuredMotos.map((vehicle) => (
                <VehicleCard
                  key={vehicle.id}
                  vehicle={vehicle}
                  selectedDays={selectedDays > 0 ? selectedDays : undefined}
                  period={period ?? undefined}
                  datesAvailability={availabilityOn(vehicle.id)}
                />
              ))}
            </div>
            <div className="mt-8 flex justify-center sm:hidden">
              <Link href="/motos" className="btn-primary px-5 py-3 text-sm">
                {home.motos.seeAllMotos} <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* ================================================================
          DESTINATIONS
      ================================================================= */}
      <section className="page-container section-y">
        <div className="mb-6 sm:mb-10">
          <p className="section-header-eyebrow">
            <span className="h-3 w-3 rounded-full bg-brand" />
            {home.destinations.eyebrow}
          </p>
          <h2 className="text-h2 text-slate-950">
            {home.destinations.title}
          </h2>
          <p className="mt-2 text-sm text-slate-500">
            {home.destinations.subtitle}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {destinations.map((destination) => {
            const Icon = destination.icon;
            return (
              <Link
                href={destination.href}
                key={destination.id}
                className="group relative aspect-[1.15] overflow-hidden rounded-2xl bg-slate-900"
              >
                <Image
                  src={destination.image}
                  alt={destination.name}
                  fill
                  sizes="(max-width: 768px) 50vw, 25vw"
                  className="object-cover motion-zoom"
                />
                <div className="absolute inset-0 bg-linear-to-t from-black/90 via-black/45 to-transparent" />
                <div className="absolute inset-0 bg-brand/0 transition-colors duration-slower group-hover:bg-brand/12" />

                {destination.tag && (
                  <div className="absolute inset-e-3 top-3">
                    <span className="badge badge-accent text-xs">{destination.tag}</span>
                  </div>
                )}

                {/* Téléphone (tuile de 164 px) : nom + flèche seulement ; « Explorer les voitures » reste lu par les
                    lecteurs d'écran. À partir de 640 px : ligne « Explorer les voitures » visible. */}
                <div className="absolute inset-x-0 bottom-0 p-3 sm:p-5">
                  <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-full bg-white/15 backdrop-blur-sm transition group-hover:bg-brand">
                    <Icon className="h-4 w-4 text-white" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-bold leading-snug text-white sm:text-base">
                    {destination.name}
                    <ArrowRight
                      className="ms-1 inline h-3.5 w-3.5 align-[-2px] text-white/85 sm:hidden rtl:rotate-180"
                      aria-hidden="true"
                    />
                  </p>
                  <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-white/85 transition group-hover:text-white max-sm:sr-only">
                    {home.destinations.explore}
                    <ArrowRight className="h-3 w-3 transition group-hover:translate-x-1 rtl:rotate-180 rtl:group-hover:-translate-x-1" aria-hidden="true" />
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
      {/* Les carrousels des marques sont en bas des catalogues : voitures sur /search, motos sur /motos */}
    </div>
  );
}
