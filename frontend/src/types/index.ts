import type { UserRole, AgencyStatus } from '@clickdrive/shared/roles';
import type { BookingStatus } from '@clickdrive/shared/booking-status';
import type { MotorcycleCategory, MotorcycleLicense, VehicleType } from '@/lib/vehicles/kind';

export type { UserRole, AgencyStatus, BookingStatus };
export type { MotorcycleCategory, MotorcycleLicense, VehicleType };

/** Taxonomie officielle ClickDrive — à utiliser partout (formulaire agence, filtres, validation) */
export type VehicleCategory =
  | 'Économique'
  | 'Compacte'
  | 'Berline'
  | 'SUV'
  | 'Luxe'
  | 'Utilitaire'
  | '7 places'
  | 'Automatique'
  | 'Citadine'
  | MotorcycleCategory;

export const VEHICLE_CATEGORIES: VehicleCategory[] = [
  'Économique',
  'Compacte',
  'Berline',
  'SUV',
  'Luxe',
  'Utilitaire',
  '7 places',
  'Automatique',
  'Citadine',
];

export type TransmissionType = 'MANUAL' | 'AUTOMATIC';
export type FuelType = 'DIESEL' | 'GASOLINE' | 'HYBRID' | 'ELECTRIC';
export type VehicleStatus = 'AVAILABLE' | 'RENTED' | 'MAINTENANCE' | 'BLOCKED';

export type DeliveryType =
  | 'AGENCY_PICKUP'
  | 'AIRPORT'
  | 'HOTEL'
  | 'ADDRESS';

export type BookingEventType =
  | 'REQUEST_CREATED'
  | 'CUSTOMER_CONFIRMED'
  | 'PDF_GENERATED'
  | 'SENT_TO_AGENCY'
  | 'AGENCY_VIEWED'
  | 'AGENCY_ACCEPTED'
  | 'AGENCY_REJECTED'
  | 'ALTERNATIVE_PROPOSED'
  | 'CLIENT_NOTIFIED'
  | 'PICKUP_READY'
  | 'RENTAL_STARTED'
  | 'RENTAL_COMPLETED'
  | 'COMMISSION_CONFIRMED'
  | 'COMMISSION_PAID'
  | 'BOOKING_CANCELLED';

export interface BookingEvent {
  id: string;
  booking_id: string;
  actor_id?: string;
  actor_role: 'CUSTOMER' | 'AGENCY_OWNER' | 'AGENCY_MANAGER' | 'AGENCY_STAFF' | 'SUPER_ADMIN' | 'SYSTEM';
  event_type: BookingEventType | string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface Agency {
  id: string;
  name: string;
  slug: string;
  description: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  logo_url: string;
  banner_url?: string;
  status: AgencyStatus;
  verified: boolean;
  rating: number;
  review_count: number;
  created_at: string;
  /** Nombre de véhicules (agrégation API admin) */
  vehicle_count?: number | null;
  /** Horaires d'ouverture, texte libre court (« Lun–Sam 8h–20h ») */
  opening_hours?: string | null;
  /** Langues parlées (codes de AGENCY_LANGUAGES) */
  languages?: string[] | null;
  /** Politique d'annulation de l'agence */
  cancellation_policy?: string | null;
  /** Frais de livraison à l'aéroport Nador-Al Aroui, en MAD (null = non renseigné) */
  delivery_fee_airport?: number | null;
  /** Frais de livraison au port de Beni Ansar, en MAD (null = non renseigné) */
  delivery_fee_port?: number | null;
  /** Remises longue durée des VOITURES (« −10 % dès 7 jours ») ; voir lib/utils/pricing */
  duration_discounts?: { min_days: number; percent: number }[] | null;
  /** Remises longue durée des MOTOS, indépendantes de celles des voitures (absent : base pas encore migrée) */
  motorcycle_duration_discounts?: { min_days: number; percent: number }[] | null;
}

export interface Vehicle {
  id: string;
  agency_id: string;
  agency?: Agency;
  unit_number: string;
  license_plate: string;
  brand: string;
  model: string;
  slug: string;
  year: number;
  /** Voiture ou moto ; absent avant la migration 20261106000100 (voir vehicleTypeOf) */
  vehicle_type?: VehicleType;
  category: VehicleCategory;
  transmission: TransmissionType;
  fuel: FuelType;
  seats: number;
  doors: number;
  air_conditioning: boolean;
  mileage: number;
  daily_price: number; // in MAD (DH)
  weekly_price?: number;
  monthly_price?: number;
  deposit: number;
  min_rental_days: number;
  status: VehicleStatus;
  published: boolean;
  featured: boolean;
  images: string[];
  features: string[];
  created_at: string;
  /** Date ISO (YYYY-MM-DD) à laquelle le véhicule RENTED redevient disponible */
  available_from?: string;
  /** Livraison à domicile / hôtel disponible */
  delivery_available?: boolean;
  /** Kilométrage illimité inclus */
  unlimited_mileage?: boolean;
  /** Âge minimum du conducteur (ex : 21) */
  min_driver_age?: number;
  /** Motos : cylindrée en cm³ */
  engine_cc?: number | null;
  /** Motos : permis exigé par l'agence */
  license_required?: MotorcycleLicense | null;
  /** Assurance incluse : responsabilité civile seule ou tous risques (null = non renseigné) */
  insurance_coverage?: 'THIRD_PARTY' | 'COMPREHENSIVE' | null;
  /** Franchise en cas de sinistre, en MAD */
  insurance_excess?: number | null;
  /** Présentation rédigée par l'agence (état, équipements, conseils) */
  description?: string | null;
}

/**
 * Véhicule alternatif proposé au client : liste blanche de champs publics.
 * Ni plaque, ni numéro d'unité interne, ni documents, ni données de l'agence.
 */
export interface AlternativeVehicleSummary {
  id: string;
  slug: string;
  brand: string;
  model: string;
  year: number;
  category: string;
  transmission: string;
  fuel: string;
  seats: number | null;
  daily_price: number;
  image: string | null;
}

export interface Booking {
  id: string;
  reference?: string; // e.g. CD-2026-001842
  booking_ref?: string; // alias rétrocompatible
  vehicle_id: string;
  vehicle?: Vehicle;
  agency_id: string;
  agency?: Agency;
  customer_id?: string;
  
  // Informations client
  first_name?: string;
  last_name?: string;
  customer_name: string;
  cin?: string;
  customer_email: string;
  customer_phone: string;
  customer_country?: string;
  birth_date?: string;
  license_number?: string;
  license_expiry?: string;

  // Dates et lieux
  start_date: string; // YYYY-MM-DD
  end_date: string;   // YYYY-MM-DD
  pickup_time: string;
  dropoff_time: string;
  pickup_location: string;
  dropoff_location: string;
  total_days: number;
  
  // Options
  delivery_type?: DeliveryType;
  flight_number?: string;
  flight_arrival_time?: string;
  child_seat?: boolean;
  additional_driver?: boolean;
  customer_notes?: string;
  agency_notes?: string;
  notes?: string;

  // Montants (aucune commission : plateforme financée par l'abonnement des agences)
  daily_price: number;
  subtotal?: number;
  total_price: number;
  deposit_amount: number;

  // Statuts
  status: BookingStatus;
  agency_status?: 'PENDING' | 'VIEWED' | 'ACCEPTED' | 'REJECTED' | 'ALTERNATIVE_PROPOSED';
  rejection_reason?: string;
  alternative_vehicle_id?: string;
  /** Véhicule alternatif proposé par l'agence : projection publique uniquement */
  alternative_vehicle?: AlternativeVehicleSummary;

  // Documents
  pdf_url?: string;

  // Timestamps
  requested_at?: string;
  reviewed_at?: string;
  confirmed_at?: string;
  completed_at?: string;
  cancelled_at?: string;
  created_at: string;
  updated_at?: string;

  // Événements timeline
  events?: BookingEvent[];
  /** Arrivée en ferry au port de Beni Ansar : compagnie, traversée, heure */
  ferry_details?: string | null;
  /** Langue du client à la demande (NULL = français) : migration 20261111000100 */
  customer_locale?: 'fr' | 'ar' | 'en' | 'de' | 'es' | 'nl' | null;
}

export interface Review {
  id: string;
  vehicle_id: string;
  agency_id: string;
  author_name: string;
  rating: number;
  comment: string;
  created_at: string;
}

export interface SearchFilters {
  query?: string;
  category?: string;
  transmission?: string;
  fuel?: string;
  minPrice?: number;
  maxPrice?: number;
  agencyId?: string;
  brand?: string;
  startDate?: string;
  endDate?: string;
  location?: string;
  sortBy?: 'price_asc' | 'price_desc' | 'rating' | 'newest';
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  slug: 'starter' | 'pro' | 'business' | 'unlimited' | string;
  min_vehicles: number;
  max_vehicles: number | null; // null = illimité
  price_monthly: number; // en MAD
  currency: string;
  features: string[];
  badge?: string;
  is_popular?: boolean;
  is_active: boolean;
  sort_order: number;
}

export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';

export interface AgencySubscription {
  id: string;
  agency_id: string;
  agency_name?: string;
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  /** Flotte du type le plus nombreux : la capacité vaut séparément pour les voitures et pour les motos */
  current_vehicles_count: number;
  /** Véhicules actifs par type (chaque type a son propre quota) */
  vehicles_by_type?: { CAR: number; MOTORCYCLE: number };
  /** Quota atteint, par type */
  at_capacity_by_type?: { CAR: boolean; MOTORCYCLE: boolean };
  vehicle_capacity: number | null; // null = illimité, valable pour chaque type
  capacity_usage_pct: number;
  is_at_capacity: boolean;
  can_add_vehicle: boolean;
  price_monthly: number;
  billing_cycle_start: string;
  billing_cycle_end: string;
  days_remaining: number;
  auto_renew: boolean;
  payment_method?: string;
  created_at: string;
  /** Formule déduite de la flotte : aucun abonnement valide (jamais compté comme revenu) */
  is_deduced?: boolean;
  /** Agence active et non archivée */
  agency_active?: boolean;
}

export type SubscriptionReminderKind = 'DUE_SOON_7' | 'DUE_SOON_1' | 'PAST_DUE' | 'EXPIRED';

/** Ligne du registre des paiements d'abonnement */
export interface SubscriptionPayment {
  id: string;
  agency_id: string | null;
  agency_name: string;
  plan_name: string;
  kind: 'PLAN_CHANGE' | 'RENEWAL' | 'ADJUSTMENT';
  amount: number;
  currency: string;
  period_start: string;
  period_end: string;
  payment_method: string;
  payment_reference: string | null;
  note: string | null;
  created_at: string;
}

export type PlanChangeRequestStatus = 'PENDING_PAYMENT' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

/** Demande de changement de formule : la nouvelle formule ne s'applique qu'après validation du paiement */
export interface PlanChangeRequest {
  id: string;
  agency_id: string;
  agency_name?: string;
  status: PlanChangeRequestStatus;
  amount_due: number;
  current_plan_name: string | null;
  requested_plan: { id: string; slug: string; name: string; price_monthly: number; max_vehicles: number | null };
  payment_reference: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface SubscriptionStats {
  monthlyRecurringRevenue: number; // MRR
  activeSubscribers: number;
  totalAgencies: number;
  fleetCapacityTotal: number;
  plansDistribution: {
    planName: string;
    slug: string;
    count: number;
    revenue: number;
  }[];
}
