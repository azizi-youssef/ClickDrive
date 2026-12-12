
import { type MotorcycleLicense, type VehicleType } from '@/lib/vehicles/kind';

export type EditableVehicle = {
  id?: string;
  vehicle_type: VehicleType;
  brand: string;
  model: string;
  year: number;
  category: string;
  transmission: 'MANUAL' | 'AUTOMATIC';
  fuel: 'DIESEL' | 'GASOLINE' | 'HYBRID' | 'ELECTRIC';
  seats: number;
  doors: number;
  air_conditioning: boolean;
  /** Motos : cylindrée (cm³) */
  engine_cc?: number | null;
  /** Motos : permis exigé */
  license_required?: MotorcycleLicense | null;
  mileage: number;
  daily_price: number;
  weekly_price?: number | null;
  monthly_price?: number | null;
  deposit: number;
  /** Assurance incluse : responsabilité civile seule ou tous risques */
  insurance_coverage?: 'THIRD_PARTY' | 'COMPREHENSIVE' | null;
  /** Franchise en cas de sinistre (DH) */
  insurance_excess?: number | null;
  min_rental_days: number;
  status: 'AVAILABLE' | 'RENTED' | 'MAINTENANCE' | 'BLOCKED';
  published: boolean;
  license_plate?: string;
  unit_number?: string;
  images: string[];
  features: string[];
  /** Présentation rédigée par l'agence */
  description?: string | null;
};

/** Nombre de photos conseillé par annonce (avertissement, non bloquant) */
export const RECOMMENDED_PHOTOS = 4;

/**
 * Valeurs de départ propres à chaque type (l'agence les ajuste). Catégorie jamais pré-remplie :
 * une catégorie par défaut oubliée finissait en ligne (ex. une berline premium classée « Économique »).
 */
export const TYPE_DEFAULTS: Record<VehicleType, Partial<EditableVehicle>> = {
  CAR: {
    category: '',
    transmission: 'MANUAL',
    fuel: 'DIESEL',
    seats: 5,
    doors: 5,
    air_conditioning: true,
    engine_cc: null,
    license_required: null,
  },
  // Aucune valeur pré-remplie pour les caractéristiques propres à la moto :
  // l'agence choisit la catégorie et saisit la cylindrée (évite d'enregistrer un « Scooter 125 cm³ » par défaut)
  MOTORCYCLE: {
    category: '',
    transmission: 'MANUAL',
    fuel: 'GASOLINE',
    seats: 2,
    doors: 0,
    air_conditioning: false,
    engine_cc: null,
    license_required: null,
  },
};

/** Étiquette de champ : casse normale, 13 px (les capitales espacées de 12 px se lisaient mal sur téléphone) */
export const labelClass = 'mb-1.5 block text-[13px] font-semibold text-slate-700';

/**
 * Champ de saisie ou liste déroulante : même hauteur (44 px au toucher, 40 px à la souris), même anneau de focus,
 * et bordure rouge quand le champ porte aria-invalid.
 */
export const inputClass =
  'h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:bg-slate-100 aria-[invalid=true]:border-red-500 aria-[invalid=true]:focus:ring-red-200 sm:h-10';

/** Champs de prix (tarif, caution) : même comportement, texte plus grand et suffixe « DH » à droite */
export const priceInputClass =
  'w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-3.5 pr-16 text-lg font-bold text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 aria-[invalid=true]:border-red-500 aria-[invalid=true]:focus:ring-red-200';
