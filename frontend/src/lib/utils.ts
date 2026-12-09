import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Format FR déterministe (pas d'Intl) — identique Node SSR et navigateur.
 * Ex. 3000 → « 3 000 » (espace fine insécable).
 */
export function formatNumber(value: number): string {
  const n = Math.round(value);
  if (!Number.isFinite(n)) return '0';
  const grouped = Math.abs(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return n < 0 ? `-${grouped}` : grouped;
}

/** Montant en dirhams (messages WhatsApp, PDF) : « 1 700 DH », espace insécable avant DH */
export function formatPrice(price: number): string {
  return `${formatNumber(price)} DH`;
}
