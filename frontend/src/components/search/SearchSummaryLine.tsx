import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Résumé réduit d'une recherche sur mobile : deux lignes et un chevron (une soixantaine de pixels).
 * Pas d'icône : sur l'accueil, le bouton Rechercher partage déjà la largeur, et le lieu doit rester lisible en entier.
 *   Aéroport Nador Al Aroui (NDR)                      ⌄
 *   29 nov. – 2 déc. · 3 jours
 * La catégorie n'est écrite que lorsqu'elle restreint la recherche : « Tous les types » (défaut) reste
 * pour les lecteurs d'écran, sans allonger la ligne. Chaque ligne se tronque plutôt que de passer à
 * la ligne, quelle que soit la langue.
 */
export function SearchSummaryLine({
  location,
  dates,
  category,
  categoryIsDefault,
  expanded = false,
  srLabel,
  className,
}: {
  /** Libellé du lieu, déjà traduit */
  location: string;
  /** Dates et durée déjà mises en forme (« 30 nov. – 3 déc. · 3 jours ») */
  dates: string;
  /** Libellé de la catégorie, déjà traduit */
  category: string;
  /** Vrai pour « Tous les types » : la catégorie n'est alors pas affichée à l'écran */
  categoryIsDefault: boolean;
  /** Formulaire déplié : le chevron se retourne */
  expanded?: boolean;
  /** Début du nom accessible du bouton (« Modifier la recherche ») */
  srLabel?: string;
  className?: string;
}) {
  return (
    <span className={cn('flex min-w-0 items-center gap-3', className)}>
      {srLabel && <span className="sr-only">{srLabel}, </span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-bold leading-5 text-ink">{location}</span>
        <span className="sr-only">, </span>
        <span className="block truncate text-[13px] leading-4 text-ink-tertiary">
          {dates}
          {categoryIsDefault ? <span className="sr-only">, {category}</span> : ` · ${category}`}
        </span>
      </span>
      <ChevronDown
        className={cn(
          'h-4 w-4 shrink-0 text-ink-secondary transition-transform duration-base motion-reduce:transition-none',
          expanded && 'rotate-180'
        )}
        aria-hidden="true"
      />
    </span>
  );
}
