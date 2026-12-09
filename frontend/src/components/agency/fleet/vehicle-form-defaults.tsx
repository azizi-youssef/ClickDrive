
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

export const labelClass = 'mb-1 block text-xs font-semibold uppercase tracking-[0.08em] text-slate-600';
