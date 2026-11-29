'use client';

import { Fragment, useId, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from '@/components/i18n/LocalizedLink';
import { ArrowRight, ArrowUpRight, Car, Motorbike } from 'lucide-react';
import type { Vehicle } from '@/types';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { categoryLabel } from '@/lib/i18n/labels';
import { isOptimizableImage } from '@/lib/utils/images';
import {
  CAR_CATEGORIES,
  CATALOG_PATHS,
  MOTORCYCLE_CATEGORIES,
  vehicleTypeOf,
  type VehicleType,
} from '@/lib/vehicles/kind';

/**
 * Visuels et accroches par catégorie (taxonomie officielle de `lib/vehicles/kind`).
 * Photos locales homogènes ; sans photo dédiée, la carte reprend la photo d'un véhicule réel de la catégorie.
 */
/** Accroches traduites : t.home.styles.pitches[catégorie] */
const CATEGORY_VISUALS: Record<string, { image?: string }> = {
  'Économique': { image: '/economique.jpg' },
  Citadine: { image: '/peugeot-208.jpg' },
  Compacte: { image: '/opel%20Astra.jpeg' },
  Berline: { image: '/Mercedes%20Class%20C%20220%20D.jpeg' },
  SUV: { image: '/suv.jpg' },
  Luxe: { image: '/g_class.jpg' },
  '7 places': { image: '/voiture%207%20places.jpeg' },
  Automatique: { image: '/peugeot-e-208.jpg' },
  Roadster: { image: '/yamaha-mt-09-yamt.png' },
  Trail: { image: '/suzuki.jpeg' },
};

/** Catégories qui décrivent aussi un attribut du véhicule : déjà couvertes si un véhicule publié le possède */
const ATTRIBUTE_CATEGORIES: Record<string, (vehicles: readonly Vehicle[]) => boolean> = {
  Automatique: (vehicles) => vehicles.some((vehicle) => vehicle.transmission === 'AUTOMATIC'),
  '7 places': (vehicles) => vehicles.some((vehicle) => (vehicle.seats ?? 0) >= 7),
};

interface CategorySummary {
  name: string;
  count: number;
  minPrice: number;
  image: string | null;
}

/** Résumé réel par catégorie : nombre de véhicules publiés, prix de départ, visuel. */
export function summarizeCategories(vehicles: readonly Vehicle[], kind: VehicleType) {
  const taxonomy: readonly string[] = kind === 'MOTORCYCLE' ? MOTORCYCLE_CATEGORIES : CAR_CATEGORIES;
  const scoped = vehicles.filter((vehicle) => vehicleTypeOf(vehicle) === kind);

  const available: CategorySummary[] = [];
  const upcoming: string[] = [];
  for (const name of taxonomy) {
    const inCategory = scoped.filter((vehicle) => vehicle.category === name);
    if (inCategory.length === 0) {
      // « Automatique » et « 7 places » sont aussi des attributs : ne pas annoncer « Bientôt : Automatique »
      // quand des voitures automatiques (rangées dans une autre catégorie) sont déjà en ligne
      if (!ATTRIBUTE_CATEGORIES[name]?.(scoped)) upcoming.push(name);
      continue;
    }
    const visual = CATEGORY_VISUALS[name];
    const fallback = inCategory.find((vehicle) => vehicle.images?.[0])?.images?.[0] ?? null;
    available.push({
      name,
      count: inCategory.length,
      minPrice: Math.min(...inCategory.map((vehicle) => vehicle.daily_price)),
      image: visual?.image ?? fallback,
    });
  }
  // Les catégories les plus fournies d'abord
  available.sort((a, b) => b.count - a.count);
  return { available, upcoming, total: scoped.length };
}

function CategoryCard({ category, kind, priority }: { category: CategorySummary; kind: VehicleType; priority: boolean }) {
  const { t, plural, money } = useTranslation();
  const copy = t.home.styles;
  const href = `${CATALOG_PATHS[kind]}?category=${encodeURIComponent(category.name)}`;
  const Icon = kind === 'MOTORCYCLE' ? Motorbike : Car;
  const countLabel = plural(category.count, kind === 'MOTORCYCLE' ? copy.motoCount : copy.carCount);
  const price = money(category.minPrice);
  const name = categoryLabel(t, category.name);
  const pitch = copy.pitches[category.name] ?? '';

  return (
    <Link
      href={href}
      // Nom lu = texte visible de la carte (WCAG 2.5.3 : la commande vocale « Économique » doit la trouver)
      className="group relative flex h-full min-h-64 flex-col justify-end overflow-hidden rounded-2xl bg-ink text-white outline-none ring-offset-2 transition-shadow duration-base hover:shadow-[0_24px_48px_-24px_rgba(11,18,32,0.55)] focus-visible:ring-2 focus-visible:ring-brand sm:min-h-72 sm:rounded-3xl lg:min-h-80"
    >
      {category.image ? (
        <Image
          src={category.image}
          alt=""
          fill
          priority={priority}
          sizes="(max-width: 640px) 78vw, (max-width: 1024px) 45vw, 30vw"
          unoptimized={!isOptimizableImage(category.image)}
          className="object-cover motion-zoom"
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center bg-linear-to-br from-slate-800 to-ink" aria-hidden="true">
          <Icon className="h-16 w-16 text-white/15" />
        </span>
      )}

      {/* Lisibilité du texte sur toutes les photos (contraste AA garanti par le dégradé) */}
      <span className="pointer-events-none absolute inset-0 bg-linear-to-t from-ink/95 via-ink/45 to-transparent" aria-hidden="true" />

      {/* Nombre réel de véhicules */}
      <span className="absolute start-4 top-4 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1 text-xs font-bold text-ink shadow-sm">
        <Icon className="h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
        {countLabel}
      </span>{' '}

      {/* Espaces explicites entre les blocs : nom lu « 2 voitures Économique … », pas « 2 voituresÉconomique » */}
      <span className="relative flex items-end justify-between gap-3 p-5">
        <span className="min-w-0">
          <span className="block text-xl font-black leading-tight tracking-tight sm:text-2xl">{name}</span>{' '}
          {pitch && <span className="mt-1 block text-sm font-medium text-white/80">{pitch}</span>}{' '}
          <span className="mt-3 block text-sm text-white/75">
            {copy.from} <span className="text-base font-extrabold text-white tabular-nums">{price}</span> {copy.perDay}
          </span>
        </span>
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 backdrop-blur-sm transition-colors duration-fast group-hover:bg-brand group-focus-visible:bg-brand motion-reduce:transition-none"
          aria-hidden="true"
        >
          <ArrowUpRight className="h-5 w-5 rtl:-scale-x-100" />
        </span>
      </span>

      {/* Accent de marque au survol */}
      <span
        className="absolute inset-x-0 bottom-0 h-1 origin-left scale-x-0 bg-brand transition-transform duration-base group-hover:scale-x-100 group-focus-visible:scale-x-100 motion-reduce:transition-none rtl:origin-right"
        aria-hidden="true"
      />
    </Link>
  );
}

function SkeletonCard() {
  return <div className="min-h-64 animate-pulse rounded-2xl bg-slate-200 motion-reduce:animate-none sm:min-h-72 sm:rounded-3xl lg:min-h-80" aria-hidden="true" />;
}

/**
 * « Trouvez votre style » : catégories réellement proposées, voitures ou motos.
 * - données réelles uniquement (nombre de véhicules publiés, prix de départ) ;
 * - catégories vides regroupées en une ligne « Bientôt » au lieu de cartes grisées ;
 * - bascule Voitures / Motos (boutons à état, annonce polie du résultat) ;
 * - mobile : défilement horizontal aimanté ; tablette : 2 colonnes ; ordinateur : 3 colonnes
 *   (une catégorie seule garde une largeur de carte, sans photo étirée sur toute la page).
 */
export function StyleExplorer({ vehicles, loading }: { vehicles: readonly Vehicle[]; loading: boolean }) {
  const { t, plural } = useTranslation();
  const styles = t.home.styles;
  const [kind, setKind] = useState<VehicleType>('CAR');
  const headingId = useId();
  const summaries = useMemo(
    () => ({ CAR: summarizeCategories(vehicles, 'CAR'), MOTORCYCLE: summarizeCategories(vehicles, 'MOTORCYCLE') }),
    [vehicles]
  );
  const current = summaries[kind];
  const copy =
    kind === 'MOTORCYCLE'
      ? { label: styles.motoLabel, empty: styles.motoEmpty, all: styles.allMotos }
      : { label: styles.carLabel, empty: styles.carEmpty, all: styles.allCars };

  return (
    <section aria-labelledby={headingId} className="page-container section-y">
      <div className="mb-6 flex flex-col gap-4 sm:mb-8 sm:flex-row sm:items-end sm:justify-between sm:gap-5">
        <div className="max-w-xl">
          <p className="section-header-eyebrow">
            <span className="h-3 w-3 rounded-full bg-brand" aria-hidden="true" />
            {styles.eyebrow}
          </p>
          <h2 id={headingId} className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl lg:text-4xl">
            {styles.title}
          </h2>
          <p className="mt-1.5 text-sm text-slate-600 sm:mt-2 sm:text-base">{styles.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Bascule voitures / motos */}
          <div role="group" aria-label={styles.typeAria} className="inline-flex max-w-full rounded-2xl bg-slate-100 p-1">
            {(['CAR', 'MOTORCYCLE'] as const).map((type) => {
              const active = type === kind;
              const Icon = type === 'MOTORCYCLE' ? Motorbike : Car;
              return (
                <button
                  key={type}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setKind(type)}
                  className={cn(
                    'inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3.5 text-sm font-bold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand sm:gap-2 sm:px-4',
                    active ? 'bg-white text-ink shadow-sm' : 'text-slate-600 hover:text-ink'
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {type === 'MOTORCYCLE' ? styles.motoLabel : styles.carLabel}
                  {!loading && (
                    <span className="tabular-nums text-slate-500">
                      {summaries[type].total}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <Link
            href={CATALOG_PATHS[kind]}
            className="hidden min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 shadow-sm outline-none transition hover:border-brand/30 hover:text-accent-text focus-visible:ring-2 focus-visible:ring-brand sm:inline-flex"
          >
            {copy.all}
            <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* Annonce du changement de type pour les lecteurs d'écran */}
      <p className="sr-only" aria-live="polite">
        {loading
          ? ''
          : plural(current.available.length, styles.available, { label: copy.label })}
      </p>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : current.available.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <p className="text-sm font-semibold text-slate-700">{copy.empty}</p>
          <Link href={CATALOG_PATHS[kind]} className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-bold text-accent-text">
            {styles.seeCatalog} <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <ul
          className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-6 sm:overflow-visible lg:grid-cols-3 sm:px-0 sm:pb-0 [&::-webkit-scrollbar]:hidden"
        >
          {current.available.map((category, index) => (
            <li key={category.name} className="w-[78vw] max-w-sm shrink-0 snap-start sm:w-auto sm:max-w-none sm:max-lg:odd:last:col-span-2">
              <CategoryCard category={category} kind={kind} priority={index === 0} />
            </li>
          ))}
        </ul>
      )}

      {!loading && current.upcoming.length > 0 && (
        // Simple mention, pas des pastilles bordées : identiques aux filtres cliquables, elles appelaient un clic sans effet
        <p className="mt-5 text-xs leading-5 text-slate-500">
          <span className="font-semibold text-slate-600">{styles.upcoming}</span>{' '}
          {current.upcoming.map((name, index) => (
            <Fragment key={name}>
              {index > 0 && ', '}
              <span>{categoryLabel(t, name)}</span>
            </Fragment>
          ))}
        </p>
      )}

      <div className="mt-6 flex justify-center sm:hidden">
        <Link
          href={CATALOG_PATHS[kind]}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-700 shadow-sm"
        >
          {copy.all} <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
