import motoHeroImage from '../../../../public/moto.jpg';
import carHeroImage from '../../../../public/voiture.jpg';




/** Photo d'en-tête et cadrage (les véhicules sont sur la droite des deux photos) */
export const HERO_IMAGES = {
  CAR: { src: carHeroImage, position: 'object-[70%_45%]' },
  MOTORCYCLE: { src: motoHeroImage, position: 'object-[65%_60%]' },
} as const;

// « Meilleures agences » retiré : il triait sur une note par défaut, sans avis réels
export type SortOption = 'price_asc' | 'price_desc' | 'featured';

export const SORT_OPTIONS: SortOption[] = ['featured', 'price_asc', 'price_desc'];

export function normalize(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
