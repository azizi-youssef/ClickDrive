import { logger } from '@/lib/observability/logger';
import { moroccoToday } from '@/lib/date/morocco';
import { createAdminClient, createClient, createPublicClient } from '@/lib/supabase/server';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { selectAll } from '@/lib/supabase/select-all';
import { withCapacityFeatures } from '@/lib/subscription/plan-capacity';
import {
  SubscriptionPlan,
  AgencySubscription,
  SubscriptionStats,
  SubscriptionStatus,
  type PlanChangeRequest,
  type PlanChangeRequestStatus,
  type SubscriptionPayment,
  type SubscriptionReminderKind,
} from '@/types';

type ManageSubscriptionAction =
  | 'change_plan'
  | 'record_payment'
  | 'start_trial'
  | 'set_custom_limit'
  | 'cancel'
  | 'set_auto_renew';

type ManageSubscriptionInput = {
  agencyId: string;
  action: ManageSubscriptionAction;
  reason?: string | null;
  planSlug?: string | null;
  months?: number;
  amount?: number | null;
  paymentReference?: string | null;
  days?: number | null;
  /** null efface la limite sur mesure */
  limit?: number | null;
  autoRenew?: boolean | null;
};

export type SubscriptionLifecycleReport = {
  applied: boolean;
  toPastDue: number;
  toCancelled: number;
  trialsExpired: number;
  toExpired: number;
};

export type SubscriptionReminderCandidate = {
  agencyId: string;
  agencyName: string;
  agencyEmail: string | null;
  planName: string;
  amount: number;
  billingCycleEnd: string;
  status: SubscriptionStatus;
  kind: SubscriptionReminderKind;
  daysLeft: number;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Palier de capacité déduit du nombre de véhicules, lu dans les formules (même règle que le trigger SQL
 * enforce_vehicle_capacity) : la plus petite formule dont la capacité couvre la flotte (capacité null = illimitée,
 * en dernier) ; au-delà de toutes les formules, la plus grande (le plafond est alors atteint).
 */
export function planForVehicleCount<T extends { max_vehicles: number | null }>(count: number, plans: T[]): T | null {
  const limit = (plan: T) => asLimit(plan.max_vehicles);
  const covering = plans
    .filter((plan) => limit(plan) === null || (limit(plan) as number) >= count)
    .sort((a, b) => (limit(a) ?? Infinity) - (limit(b) ?? Infinity));
  if (covering.length > 0) return covering[0];
  const largest = [...plans].sort((a, b) => (limit(b) ?? Infinity) - (limit(a) ?? Infinity));
  return largest[0] ?? null;
}

type CapacityPlan = { id: string; slug: string; name: string; max_vehicles: number | null; is_active?: boolean };

export type VehicleKind = 'CAR' | 'MOTORCYCLE';
export type VehicleCounts = Record<VehicleKind, number>;

/** Chaque type de véhicule a son propre quota : la flotte qui compte pour la formule est celle du type le plus nombreux */
export function busiestFleet(counts: VehicleCounts): number {
  return Math.max(counts.CAR, counts.MOTORCYCLE);
}

type VehicleCapacityCheck = {
  allowed: boolean;
  vehicleType?: VehicleKind;
  currentCount: number;
  maxVehicles: number | null;
  planName: string;
  reason?: string;
  /** Vérification impossible (base, configuration) : l'ajout est refusé (fail-closed) */
  unavailable?: boolean;
};

/** Statuts d'abonnement dont la formule fixe la capacité (PAST_DUE : délai de grâce) */
const CAPACITY_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['ACTIVE', 'TRIAL', 'PAST_DUE']);

/* Statuts comptés dans le revenu mensuel récurrent (ACTIVE, TRIAL) : règle appliquée en base,
   admin_subscription_statistics() et analytics_subscription_report() */

export type CapacitySubscription = {
  status: string | null;
  custom_vehicle_limit: number | null;
  plan: CapacityPlan | null;
};

export type EffectiveCapacity = { plan: CapacityPlan; maxVehicles: number | null; deduced: boolean };

function asLimit(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const limit = Number(value);
  return Number.isFinite(limit) ? limit : null;
}

/**
 * Capacité effective d'une agence — même règle que le trigger SQL enforce_vehicle_capacity() :
 * - abonnement ACTIVE / TRIAL / PAST_DUE : limite de sa formule, ou custom_vehicle_limit s'il est défini ;
 * - sans abonnement, ou abonnement CANCELLED / EXPIRED : palier déduit de la flotte parmi les formules en base ;
 * - aucune formule trouvée : null (l'appelant refuse, fail-closed). max null = illimité.
 */
export function resolveEffectiveCapacity(
  subscription: CapacitySubscription | null,
  vehicleCount: number,
  activePlans: CapacityPlan[]
): EffectiveCapacity | null {
  if (subscription?.plan && CAPACITY_SUBSCRIPTION_STATUSES.has(String(subscription.status))) {
    const custom = asLimit(subscription.custom_vehicle_limit);
    return { plan: subscription.plan, maxVehicles: custom ?? asLimit(subscription.plan.max_vehicles), deduced: false };
  }
  // Palier parmi toutes les formules fournies ; s'il est désactivé : null (refus, comme le trigger SQL)
  const plan = planForVehicleCount(vehicleCount, activePlans);
  return plan && plan.is_active !== false ? { plan, maxVehicles: asLimit(plan.max_vehicles), deduced: true } : null;
}

type SubscriptionRow = {
  id: string;
  agency_id: string;
  status: SubscriptionStatus | null;
  custom_vehicle_limit: number | null;
  billing_cycle_start: string | null;
  billing_cycle_end: string | null;
  price_paid: number | string | null;
  auto_renew: boolean | null;
  payment_method: string | null;
  created_at: string | null;
  plan: Record<string, unknown> | null;
};

/** Équipements d'un forfait : tableau JSON, ou texte JSON (colonne non typée) */
function planFeatures(value: unknown): string[] {
  if (Array.isArray(value)) return value as string[];
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function toSubscriptionPlan(raw: Record<string, unknown>): SubscriptionPlan {
  const bounds = { min_vehicles: Number(raw.min_vehicles || 1), max_vehicles: asLimit(raw.max_vehicles) };
  return {
    id: String(raw.id),
    name: String(raw.name),
    slug: String(raw.slug),
    min_vehicles: Number(raw.min_vehicles || 1),
    max_vehicles: asLimit(raw.max_vehicles),
    price_monthly: Number(raw.price_monthly || 0),
    currency: String(raw.currency || 'MAD'),
    features: withCapacityFeatures(planFeatures(raw.features), bounds),
    badge: (raw.badge as string | undefined) || undefined,
    is_popular: Boolean(raw.is_popular),
    is_active: Boolean(raw.is_active),
    sort_order: Number(raw.sort_order || 0),
  };
}

const PLAN_CHANGE_SELECT =
  'id, agency_id, status, amount_due, payment_reference, decision_note, created_at, decided_at, ' +
  'agency:agencies(name), current_plan:subscription_plans!current_plan_id(name), ' +
  'requested_plan:subscription_plans!requested_plan_id(id, slug, name, price_monthly, max_vehicles)';

type PlanChangeRow = {
  id: string;
  agency_id: string;
  status: PlanChangeRequestStatus;
  amount_due: number | string;
  payment_reference: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  agency: { name: string } | null;
  current_plan: { name: string } | null;
  requested_plan: { id: string; slug: string; name: string; price_monthly: number | string; max_vehicles: number | null };
};

/** Grille tarifaire officielle ClickDrive par capacité de flotte */
export const DEFAULT_SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'plan-starter',
    name: 'Starter',
    slug: 'starter',
    min_vehicles: 1,
    max_vehicles: 15,
    price_monthly: 300,
    currency: 'MAD',
    badge: 'Petite flotte',
    is_popular: false,
    is_active: true,
    sort_order: 1,
    features: [
      'Jusqu’à 15 voitures et 15 motos actives',
      'Montant des locations encaissé en totalité par l’agence',
      'Gestion en direct du calendrier et des indisponibilités',
      'Demandes de réservation reçues par e-mail et WhatsApp',
      'Assistance standard par WhatsApp',
    ],
  },
  {
    id: 'plan-pro',
    name: 'Pro',
    slug: 'pro',
    min_vehicles: 16,
    max_vehicles: 25,
    price_monthly: 400,
    currency: 'MAD',
    badge: 'Le plus populaire',
    is_popular: true,
    is_active: true,
    sort_order: 2,
    features: [
      'Jusqu’à 25 voitures et 25 motos actives',
      'Montant des locations encaissé en totalité par l’agence',
      'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
      'Exports Excel des réservations et des finances',
      'Assistance prioritaire 7j/7',
    ],
  },
  {
    id: 'plan-business',
    name: 'Flotte Business',
    slug: 'business',
    min_vehicles: 26,
    max_vehicles: 35,
    price_monthly: 500,
    currency: 'MAD',
    badge: 'Grande flotte',
    is_popular: false,
    is_active: true,
    sort_order: 3,
    features: [
      'Jusqu’à 35 voitures et 35 motos actives',
      'Montant des locations encaissé en totalité par l’agence',
      'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
      'Exports Excel des réservations et des finances',
      'Interlocuteur ClickDrive dédié',
    ],
  },
  {
    id: 'plan-unlimited',
    name: 'Concession Premium',
    slug: 'unlimited',
    min_vehicles: 36,
    max_vehicles: 45,
    price_monthly: 600,
    currency: 'MAD',
    badge: 'Flotte étendue',
    is_popular: false,
    is_active: true,
    sort_order: 4,
    features: [
      'Jusqu’à 45 voitures et 45 motos actives',
      'Montant des locations encaissé en totalité par l’agence',
      'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
      'Exports Excel des réservations et des finances',
      'Au-delà de 45 véhicules : limite sur mesure sur devis',
    ],
  },
];

class SubscriptionService {
  /**
   * Récupère la liste de tous les forfaits disponibles.
   */
  async getSubscriptionPlans(): Promise<SubscriptionPlan[]> {
    try {
      // Grille publique : client anon soumis à la RLS (formules actives), aucun droit élevé
      const supabase = createPublicClient();
      if (supabase) {
        const { data, error } = await supabase
          .from('subscription_plans')
          .select('*')
          .eq('is_active', true)
          .order('sort_order', { ascending: true });

        if (!error && data && data.length > 0) {
          return data.map((row) => toSubscriptionPlan(row as Record<string, unknown>));
        }
      }
    } catch (error) {
      logger.error('subscription_service.formules_illisibles_en_base', { error });
    }

    // Affichage seulement : identifiants non-UUID, refusés par toute écriture (manageAgencySubscription, requestPlanChange)
    logger.warn('subscription_service.grille_par_defaut_affichee_formules');
    return DEFAULT_SUBSCRIPTION_PLANS;
  }

  /**
   * Trouver un plan adapté selon un nombre de véhicules.
   */
  findPlanForCount(count: number, plans: SubscriptionPlan[] = DEFAULT_SUBSCRIPTION_PLANS): SubscriptionPlan {
    const active = plans.filter((plan) => plan.is_active !== false);
    return planForVehicleCount(count, active.length > 0 ? active : plans) ?? plans[0];
  }

  /**
   * Abonnement affiché d'une agence, à partir de données déjà lues (aucune requête) :
   * même règle de capacité que le contrôle d'ajout et le trigger SQL.
   */
  private buildAgencySubscription(input: {
    agencyId: string;
    agencyName: string;
    agencyActive: boolean;
    row: SubscriptionRow | null;
    counts: VehicleCounts;
    plans: SubscriptionPlan[];
  }): AgencySubscription {
    const { agencyId, agencyName, agencyActive, row, counts, plans } = input;
    const vehicleCount = busiestFleet(counts);
    const subscribedPlan = row?.plan ? toSubscriptionPlan(row.plan) : null;
    const validSubscription = Boolean(subscribedPlan && CAPACITY_SUBSCRIPTION_STATUSES.has(String(row?.status)));

    const plan = validSubscription && subscribedPlan ? subscribedPlan : subscribedPlan ?? this.findPlanForCount(vehicleCount, plans);
    const capacity = validSubscription
      ? asLimit(row?.custom_vehicle_limit) ?? plan.max_vehicles
      : this.findPlanForCount(vehicleCount, plans).max_vehicles;

    const today = moroccoToday();
    const end = new Date();
    end.setMonth(end.getMonth() + 1);
    const billingEnd = row?.billing_cycle_end || end.toISOString().slice(0, 10);
    const daysRemaining = Math.max(0, Math.ceil((new Date(billingEnd).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));

    return {
      id: row?.id || `sub-${agencyId}`,
      agency_id: agencyId,
      agency_name: agencyName,
      plan,
      status: (row?.status as SubscriptionStatus) || 'ACTIVE',
      current_vehicles_count: vehicleCount,
      vehicle_capacity: capacity,
      capacity_usage_pct: capacity === null ? 0 : Math.min(100, Math.round((vehicleCount / Math.max(1, capacity)) * 100)),
      vehicles_by_type: counts,
      at_capacity_by_type: {
        CAR: capacity !== null && counts.CAR >= capacity,
        MOTORCYCLE: capacity !== null && counts.MOTORCYCLE >= capacity,
      },
      is_at_capacity: capacity !== null && vehicleCount >= capacity,
      can_add_vehicle: capacity === null || vehicleCount < capacity,
      price_monthly: row ? Number(row.price_paid || plan.price_monthly) : plan.price_monthly,
      billing_cycle_start: row?.billing_cycle_start || today,
      billing_cycle_end: billingEnd,
      days_remaining: daysRemaining,
      auto_renew: Boolean(row?.auto_renew ?? true),
      payment_method: row?.payment_method || 'VIREMENT',
      created_at: row?.created_at || new Date().toISOString(),
      // Formule déduite de la flotte (aucun abonnement valide) : jamais comptée comme revenu
      is_deduced: !validSubscription,
      agency_active: agencyActive,
    };
  }

  /**
   * Récupère l'abonnement et la capacité actuelle d'une concession.
   * Les véhicules archivés ne comptent pas. Toute erreur de lecture est levée (jamais un compte à 0 silencieux).
   */
  async getAgencySubscription(agencyId: string): Promise<AgencySubscription> {
    const plans = await this.getSubscriptionPlans();
    // Service-role explicite : les routes appelantes ont vérifié la permission sur l'agence (ou la plateforme)
    const supabase = await requireServiceRoleClient('subscription.read');

    const [agencyRes, motoRes, carRes, subscriptionRes] = await Promise.all([
      supabase.from('agencies').select('name, status, archived_at').eq('id', agencyId).maybeSingle(),
      supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('agency_id', agencyId).is('archived_at', null).eq('vehicle_type', 'MOTORCYCLE'),
      supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('agency_id', agencyId).is('archived_at', null).neq('vehicle_type', 'MOTORCYCLE'),
      supabase.from('agency_subscriptions').select('*, plan:subscription_plans(*)').eq('agency_id', agencyId).maybeSingle(),
    ]);
    const failure = agencyRes.error ?? motoRes.error ?? carRes.error ?? subscriptionRes.error;
    if (failure) throw new Error(`Abonnement illisible : ${failure.message}`);

    const agency = agencyRes.data as { name: string; status: string; archived_at: string | null } | null;
    return this.buildAgencySubscription({
      agencyId,
      agencyName: agency?.name ?? 'Mon agence',
      agencyActive: agency?.status === 'ACTIVE' && !agency.archived_at,
      row: (subscriptionRes.data as unknown as SubscriptionRow | null) ?? null,
      counts: { CAR: carRes.count ?? 0, MOTORCYCLE: motoRes.count ?? 0 },
      plans,
    });
  }

  /**
   * Contrôle de capacité avant l'ajout d'un véhicule. Fail-closed : toute erreur de lecture, configuration
   * absente ou formule introuvable refuse l'ajout (`unavailable`). Lecture service-role justifiée : le quota
   * se calcule sur toute la flotte de l'agence, quel que soit le droit de lecture de l'appelant (la route a
   * vérifié vehicles.manage). Le trigger SQL enforce_vehicle_capacity() applique la même règle de façon atomique.
   */
  async canAgencyAddVehicle(agencyId: string, vehicleType: VehicleKind = 'CAR'): Promise<VehicleCapacityCheck> {
    const UNVERIFIABLE =
      'La capacité de votre formule ne peut pas être vérifiée pour le moment. Réessayez dans quelques instants.';
    const unavailable = (): VehicleCapacityCheck => ({
      allowed: false,
      vehicleType,
      unavailable: true,
      currentCount: 0,
      maxVehicles: null,
      planName: '',
      reason: UNVERIFIABLE,
    });

    if (!UUID_PATTERN.test(agencyId)) return unavailable();

    let supabase: Awaited<ReturnType<typeof requireServiceRoleClient>>;
    try {
      supabase = await requireServiceRoleClient('subscription.capacity');
    } catch {
      return unavailable();
    }

    try {
      const [subscriptionRes, motoRes, carRes, plansRes] = await Promise.all([
        supabase
          .from('agency_subscriptions')
          .select('status, custom_vehicle_limit, plan:subscription_plans(id, slug, name, max_vehicles)')
          .eq('agency_id', agencyId)
          .maybeSingle(),
        supabase
          .from('vehicles')
          .select('id', { count: 'exact', head: true })
          .eq('agency_id', agencyId)
          .is('archived_at', null)
          .eq('vehicle_type', 'MOTORCYCLE'),
        supabase
          .from('vehicles')
          .select('id', { count: 'exact', head: true })
          .eq('agency_id', agencyId)
          .is('archived_at', null)
          .neq('vehicle_type', 'MOTORCYCLE'),
        supabase.from('subscription_plans').select('id, slug, name, max_vehicles, is_active'),
      ]);

      if (subscriptionRes.error || motoRes.error || carRes.error || plansRes.error || typeof motoRes.count !== 'number' || typeof carRes.count !== 'number') {
        logger.error('subscription_service.capacity_check_failed', { detail: subscriptionRes.error?.message ?? motoRes.error?.message ?? carRes.error?.message ?? plansRes.error?.message ?? 'nombre de véhicules absent' });
        return unavailable();
      }

      const subscription = subscriptionRes.data as
        | { status: string | null; custom_vehicle_limit: number | null; plan?: CapacityPlan | CapacityPlan[] | null }
        | null;
      const rawPlan = subscription?.plan ?? null;
      const counts: VehicleCounts = { CAR: carRes.count, MOTORCYCLE: motoRes.count };
      // Quota propre au type ajouté ; le palier déduit (sans abonnement valide) se lit sur le type le plus nombreux
      const currentCount = counts[vehicleType];
      const effective = resolveEffectiveCapacity(
        subscription
          ? {
              status: subscription.status,
              custom_vehicle_limit: subscription.custom_vehicle_limit,
              plan: Array.isArray(rawPlan) ? rawPlan[0] ?? null : rawPlan,
            }
          : null,
        busiestFleet(counts),
        (plansRes.data ?? []) as CapacityPlan[]
      );
      if (!effective) {
        logger.error('subscription_service.capacity_check_failed_no_matching', { error: agencyId });
        return unavailable();
      }

      const { plan, maxVehicles } = effective;
      if (maxVehicles !== null && currentCount >= maxVehicles) {
        const noun = vehicleType === 'MOTORCYCLE' ? 'motos' : 'voitures';
        return {
          allowed: false,
          vehicleType,
          currentCount,
          maxVehicles,
          planName: plan.name,
          reason: `Quota de ${noun} atteint (${currentCount}/${maxVehicles}). Passez à la formule supérieure pour ajouter ${vehicleType === 'MOTORCYCLE' ? 'cette moto' : 'cette voiture'}.`,
        };
      }
      return { allowed: true, vehicleType, currentCount, maxVehicles, planName: plan.name };
    } catch (error) {
      logger.error('subscription_service.capacity_check_threw', { error });
      return unavailable();
    }
  }

  /**
   * Action de l'administration sur l'abonnement d'une agence (changement direct avec motif, paiement /
   * renouvellement, essai, limite sur mesure, résiliation, renouvellement automatique). Une seule transaction
   * SQL (admin_manage_subscription) : contrôle de la flotte, registre des paiements et journal d'audit ensemble.
   * Service-role : la route a vérifié la permission d'administration plateforme.
   */
  async manageAgencySubscription(
    input: ManageSubscriptionInput,
    adminId: string
  ): Promise<{ success: true; subscription: AgencySubscription } | { success: false; error: string; code?: string }> {
    if (!UUID_PATTERN.test(input.agencyId)) return { success: false, error: 'Agence introuvable.', code: 'not_found' };
    const supabase = await requireServiceRoleClient('subscription.manage');

    const { data: outcome, error } = await supabase.rpc('admin_manage_subscription', {
      p_agency_id: input.agencyId,
      p_action: input.action,
      p_admin_id: adminId,
      p_reason: input.reason ?? null,
      p_plan_slug: input.planSlug ?? null,
      p_months: input.months ?? 1,
      p_amount: input.amount ?? null,
      p_payment_reference: input.paymentReference ?? null,
      p_days: input.days ?? null,
      p_limit: input.limit ?? null,
      p_auto_renew: input.autoRenew ?? null,
    });
    if (error) {
      logger.error('subscription_service.action_d_abonnement_non_enregistree', { error });
      return { success: false, error: 'L’action n’a pas pu être enregistrée.' };
    }

    const result = (outcome ?? {}) as { ok?: boolean; code?: string; vehicles?: number; max_vehicles?: number };
    if (!result.ok) {
      const messages: Record<string, string> = {
        not_found: 'Agence introuvable.',
        reason_required: 'Indiquez le motif de cette action (3 caractères minimum).',
        plan_unavailable: 'Cette formule n’est pas disponible.',
        fleet_exceeds_plan: `La flotte actuelle (${result.vehicles ?? '?'} véhicules) dépasse la capacité de cette formule (${result.max_vehicles ?? '?'}).`,
        payment_reference_required: 'Indiquez la référence du paiement reçu.',
        amount_invalid: 'Le montant est invalide.',
        months_invalid: 'La durée doit être de 1 à 12 mois.',
        days_invalid: 'La durée de l’essai doit être de 1 à 90 jours.',
        no_subscription: 'Cette agence n’a pas encore d’abonnement : choisissez d’abord une formule.',
        limit_below_fleet: `La limite ne peut pas être inférieure à la flotte actuelle (${result.vehicles ?? '?'} véhicules).`,
        auto_renew_required: 'Indiquez si le renouvellement est automatique.',
      };
      return { success: false, code: result.code, error: messages[result.code ?? ''] ?? 'L’action n’a pas pu être enregistrée.' };
    }

    return { success: true, subscription: await this.getAgencySubscription(input.agencyId) };
  }

  /**
   * Modifie la capacité (nombre de véhicules) d'une formule. Une transaction SQL (admin_set_plan_capacity) :
   * motif obligatoire, ordre des formules conservé, refus si une agence abonnée dépasserait la nouvelle capacité,
   * journal d'audit. Service-role : la route a vérifié la permission d'administration plateforme.
   */
  async setPlanCapacity(
    input: { planSlug: string; maxVehicles: number; reason: string },
    adminId: string
  ): Promise<{ success: true; changed: boolean; plans: SubscriptionPlan[] } | { success: false; error: string; code?: string }> {
    const supabase = await requireServiceRoleClient('subscription.plan_capacity');
    const { data: outcome, error } = await supabase.rpc('admin_set_plan_capacity', {
      p_plan_slug: input.planSlug,
      p_max_vehicles: input.maxVehicles,
      p_admin_id: adminId,
      p_reason: input.reason,
    });
    if (error) {
      logger.error('subscription_service.capacite_de_formule_non_enregistree', { error });
      return { success: false, error: 'La capacité n’a pas pu être enregistrée.' };
    }

    const result = (outcome ?? {}) as { ok?: boolean; code?: string; changed?: boolean; bound?: number; plan?: string; agencies?: number; vehicles?: number };
    if (!result.ok) {
      const messages: Record<string, string> = {
        reason_required: 'Indiquez le motif de cette modification (3 caractères minimum).',
        capacity_invalid: 'La capacité doit être un nombre entier de 1 à 10 000.',
        plan_unavailable: 'Cette formule n’est pas disponible.',
        plan_unlimited: 'La formule sans plafond n’est pas modifiable ici.',
        below_previous_plan: `La capacité doit dépasser celle de la formule « ${result.plan ?? 'précédente'} » (${result.bound ?? '?'} véhicules).`,
        above_next_plan: `La capacité doit rester inférieure à celle de la formule « ${result.plan ?? 'suivante'} » (${result.bound ?? '?'} véhicules).`,
        agencies_exceed: `${result.agencies ?? '?'} agence(s) abonnée(s) ont déjà plus de véhicules (jusqu’à ${result.vehicles ?? '?'}) : réduisez d’abord leur flotte ou donnez-leur une limite sur mesure.`,
      };
      return { success: false, code: result.code, error: messages[result.code ?? ''] ?? 'La capacité n’a pas pu être enregistrée.' };
    }
    return { success: true, changed: result.changed !== false, plans: await this.getSubscriptionPlans() };
  }

  /* ── Registre des paiements d'abonnement ──────────────────────────────────── */

  /** Derniers paiements enregistrés (toutes agences, ou une seule). Erreur de lecture levée. */
  async listPayments(options: { agencyId?: string; limit?: number } = {}): Promise<SubscriptionPayment[]> {
    const supabase = await requireServiceRoleClient('subscription.list_payments');
    let query = supabase
      .from('subscription_payments')
      .select('id, agency_id, agency_name, plan_name, kind, amount, currency, period_start, period_end, payment_method, payment_reference, note, created_at')
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(options.limit ?? 50, 1), 200));
    if (options.agencyId) query = query.eq('agency_id', options.agencyId);
    const { data, error } = await query;
    if (error) throw new Error(`Registre des paiements illisible : ${error.message}`);
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      agency_id: (row.agency_id as string | null) ?? null,
      agency_name: String(row.agency_name ?? ''),
      plan_name: String(row.plan_name ?? ''),
      kind: row.kind as SubscriptionPayment['kind'],
      amount: Number(row.amount) || 0,
      currency: String(row.currency ?? 'MAD'),
      period_start: String(row.period_start),
      period_end: String(row.period_end),
      payment_method: String(row.payment_method ?? 'VIREMENT'),
      payment_reference: (row.payment_reference as string | null) ?? null,
      note: (row.note as string | null) ?? null,
      created_at: String(row.created_at),
    }));
  }

  /* ── Cycle de vie (tâche planifiée) ───────────────────────────────────────── */

  /** Applique (ou simule) les échéances : retard, résiliation, fin d'essai, expiration */
  async runLifecycle(apply: boolean): Promise<SubscriptionLifecycleReport> {
    const supabase = await requireServiceRoleClient('subscription.lifecycle');
    const { data, error } = await supabase.rpc('process_subscription_lifecycle', { p_apply: apply });
    if (error) throw new Error(`Cycle de vie des abonnements impossible : ${error.message}`);
    const report = (data ?? {}) as Record<string, unknown>;
    return {
      applied: Boolean(report.applied),
      toPastDue: Number(report.toPastDue) || 0,
      toCancelled: Number(report.toCancelled) || 0,
      trialsExpired: Number(report.trialsExpired) || 0,
      toExpired: Number(report.toExpired) || 0,
    };
  }

  /** Abonnements à relancer (J-7, J-1, retard, expiration) qui n'ont pas encore reçu leur relance */
  async reminderCandidates(): Promise<SubscriptionReminderCandidate[]> {
    const supabase = await requireServiceRoleClient('subscription.reminders');
    const { data, error } = await supabase.rpc('subscription_reminder_candidates');
    if (error) throw new Error(`Relances d’abonnement illisibles : ${error.message}`);
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      agencyId: String(row.agency_id),
      agencyName: String(row.agency_name ?? ''),
      agencyEmail: (row.agency_email as string | null) ?? null,
      planName: String(row.plan_name ?? ''),
      amount: Number(row.amount) || 0,
      billingCycleEnd: String(row.billing_cycle_end),
      status: String(row.status) as SubscriptionStatus,
      kind: row.kind as SubscriptionReminderKind,
      daysLeft: Number(row.days_left) || 0,
    }));
  }

  /** Journalise une relance envoyée : elle ne sera pas renvoyée pour la même échéance */
  async recordReminder(candidate: SubscriptionReminderCandidate, channelStatus: string): Promise<void> {
    const supabase = await requireServiceRoleClient('subscription.record_reminder');
    const { error } = await supabase.from('subscription_reminders').upsert(
      { agency_id: candidate.agencyId, kind: candidate.kind, cycle_end: candidate.billingCycleEnd, channel_status: channelStatus },
      { onConflict: 'agency_id,kind,cycle_end', ignoreDuplicates: true }
    );
    if (error) throw new Error(`Relance non journalisée : ${error.message}`);
  }

  /* ── Demandes de changement de formule (validées après paiement) ───────────── */

  private toPlanChangeRequest(row: PlanChangeRow): PlanChangeRequest {
    return {
      id: row.id,
      agency_id: row.agency_id,
      agency_name: row.agency?.name,
      status: row.status,
      amount_due: Number(row.amount_due) || 0,
      current_plan_name: row.current_plan?.name ?? null,
      requested_plan: {
        id: row.requested_plan.id,
        slug: row.requested_plan.slug,
        name: row.requested_plan.name,
        price_monthly: Number(row.requested_plan.price_monthly) || 0,
        max_vehicles: row.requested_plan.max_vehicles,
      },
      payment_reference: row.payment_reference,
      decision_note: row.decision_note,
      created_at: row.created_at,
      decided_at: row.decided_at,
    };
  }

  /** Demande en attente de paiement d'une agence (une au plus), ou null */
  async getPendingPlanChange(agencyId: string): Promise<PlanChangeRequest | null> {
    const supabase = await createAdminClient();
    if (!supabase) return null;
    const { data, error } = await supabase
      .from('subscription_change_requests')
      .select(PLAN_CHANGE_SELECT)
      .eq('agency_id', agencyId)
      .eq('status', 'PENDING_PAYMENT')
      .maybeSingle();
    if (error) {
      logger.error('subscription_service.lecture_de_la_demande_en', { error });
      return null;
    }
    return data ? this.toPlanChangeRequest(data as unknown as PlanChangeRow) : null;
  }

  /**
   * Une agence demande une autre formule : rien ne change tant que l'administration n'a pas
   * reçu le paiement et validé la demande. Une seule demande en attente par agence.
   */
  async requestPlanChange(
    agencyId: string,
    planSlug: string,
    requestedBy: string
  ): Promise<{ success: true; request: PlanChangeRequest } | { success: false; error: string; conflict?: boolean }> {
    const plans = await this.getSubscriptionPlans();
    const target = plans.find((plan) => plan.slug === planSlug && plan.is_active !== false);
    if (!target) return { success: false, error: 'Formule introuvable.' };
    if (!UUID_PATTERN.test(target.id)) return { success: false, error: 'Les formules sont momentanément indisponibles.' };

    const current = await this.getAgencySubscription(agencyId);
    if (current.plan.slug === target.slug) return { success: false, error: 'Cette formule est déjà la vôtre.' };
    if (target.max_vehicles !== null && target.max_vehicles < current.current_vehicles_count) {
      return { success: false, error: 'Votre flotte dépasse la capacité de cette formule.' };
    }

    const supabase = await createAdminClient();
    if (!supabase) return { success: false, error: 'Base de données indisponible.' };

    const { data, error } = await supabase
      .from('subscription_change_requests')
      .insert({
        agency_id: agencyId,
        current_plan_id: UUID_PATTERN.test(current.plan.id ?? '') ? current.plan.id : null,
        requested_plan_id: target.id,
        amount_due: target.price_monthly,
        requested_by: requestedBy,
      })
      .select(PLAN_CHANGE_SELECT)
      .single();
    if (error) {
      if (error.code === '23505') {
        return { success: false, conflict: true, error: 'Une demande de changement est déjà en attente de paiement.' };
      }
      logger.error('subscription_service.demande_de_changement_non_enregistree', { error });
      return { success: false, error: 'La demande n’a pas pu être enregistrée.' };
    }
    return { success: true, request: this.toPlanChangeRequest(data as unknown as PlanChangeRow) };
  }

  /** L'agence retire sa demande tant qu'elle n'est pas traitée */
  async cancelPlanChange(agencyId: string, requestId: string): Promise<{ success: boolean; error?: string }> {
    const supabase = await createAdminClient();
    if (!supabase) return { success: false, error: 'Base de données indisponible.' };
    const { data, error } = await supabase
      .from('subscription_change_requests')
      .update({ status: 'CANCELLED', decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', requestId)
      .eq('agency_id', agencyId)
      .eq('status', 'PENDING_PAYMENT')
      .select('id')
      .maybeSingle();
    if (error) return { success: false, error: 'La demande n’a pas pu être annulée.' };
    if (!data) return { success: false, error: 'Aucune demande en attente.' };
    return { success: true };
  }

  /** Demandes pour l'administration (en attente d'abord) */
  async listPlanChangeRequests(status?: PlanChangeRequestStatus): Promise<PlanChangeRequest[]> {
    const supabase = await createAdminClient();
    if (!supabase) throw new Error('Base de données indisponible.');
    let query = supabase
      .from('subscription_change_requests')
      .select(PLAN_CHANGE_SELECT)
      .order('created_at', { ascending: false })
      .limit(100);
    if (status) query = query.eq('status', status);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as PlanChangeRow[]).map((row) => this.toPlanChangeRequest(row));
  }

  /**
   * Décision de l'administration. Validation = paiement reçu : la formule demandée est appliquée
   * (nouveau cycle de facturation), puis la demande est close. Refus : la formule actuelle reste.
   */
  async decidePlanChange(
    requestId: string,
    decision: 'APPROVED' | 'REJECTED',
    adminId: string,
    details: { paymentReference?: string | null; note?: string | null } = {}
  ): Promise<{ success: boolean; error?: string; request?: PlanChangeRequest }> {
    if (!UUID_PATTERN.test(requestId)) return { success: false, error: 'Demande introuvable.' };
    // Service-role explicite : la route a vérifié la permission d'administration plateforme
    const supabase = await requireServiceRoleClient('subscription.decide_plan_change');

    // Une seule transaction (admin_decide_plan_change) : verrou de la demande, formule appliquée et demande
    // close ensemble. Deux décisions simultanées ne peuvent plus diverger.
    const { data: outcome, error } = await supabase.rpc('admin_decide_plan_change', {
      p_request_id: requestId,
      p_decision: decision,
      p_admin_id: adminId,
      p_payment_reference: details.paymentReference ?? null,
      p_note: details.note ?? null,
    });
    if (error) {
      logger.error('subscription_service.decision_non_enregistree', { error });
      return { success: false, error: 'La décision n’a pas pu être enregistrée.' };
    }

    const result = (outcome ?? {}) as { ok?: boolean; code?: string; vehicles?: number; max_vehicles?: number };
    if (!result.ok) {
      const messages: Record<string, string> = {
        not_found: 'Demande introuvable.',
        already_decided: 'Cette demande a déjà été traitée.',
        plan_unavailable: 'La formule demandée n’est plus disponible.',
        payment_reference_required: 'Indiquez la référence du paiement reçu avant de valider.',
        fleet_exceeds_plan: `La flotte actuelle (${result.vehicles ?? '?'} véhicules) dépasse la capacité de la formule demandée (${result.max_vehicles ?? '?'}).`,
      };
      return { success: false, error: messages[result.code ?? ''] ?? 'La décision n’a pas pu être enregistrée.' };
    }

    const { data } = await supabase.from('subscription_change_requests').select(PLAN_CHANGE_SELECT).eq('id', requestId).maybeSingle();
    return { success: true, request: data ? this.toPlanChangeRequest(data as unknown as PlanChangeRow) : undefined };
  }

  /**
   * Vue globale pour l'administration ClickDrive : 4 requêtes au total (et non ~4 par agence).
   * Agences archivées exclues ; véhicules archivés non comptés. Une erreur de lecture est levée.
   */
  async getAllAgencySubscriptions(): Promise<AgencySubscription[]> {
    // Vue plateforme : service-role explicite (la route vérifie la permission d'administration)
    const supabase = await requireServiceRoleClient('subscription.list_all');

    const [plans, agenciesRes, subscriptionsRes, vehicles] = await Promise.all([
      this.getSubscriptionPlans(),
      supabase.from('agencies').select('id, name, status, archived_at').is('archived_at', null).order('name', { ascending: true }),
      supabase.from('agency_subscriptions').select('*, plan:subscription_plans(*)'),
      selectAll<{ id: string; agency_id: string; vehicle_type: string | null }>((from, to) =>
        supabase.from('vehicles').select('id, agency_id, vehicle_type').is('archived_at', null).order('id').range(from, to)
      ),
    ]);
    const failure = agenciesRes.error ?? subscriptionsRes.error;
    if (failure) throw new Error(`Abonnements illisibles : ${failure.message}`);

    const vehicleCounts = new Map<string, VehicleCounts>();
    for (const vehicle of vehicles) {
      const counts = vehicleCounts.get(vehicle.agency_id) ?? { CAR: 0, MOTORCYCLE: 0 };
      counts[vehicle.vehicle_type === 'MOTORCYCLE' ? 'MOTORCYCLE' : 'CAR'] += 1;
      vehicleCounts.set(vehicle.agency_id, counts);
    }
    const rows = new Map(
      ((subscriptionsRes.data ?? []) as unknown as SubscriptionRow[]).map((row) => [row.agency_id, row] as const)
    );

    return ((agenciesRes.data ?? []) as { id: string; name: string; status: string; archived_at: string | null }[]).map(
      (agency) =>
        this.buildAgencySubscription({
          agencyId: agency.id,
          agencyName: agency.name,
          agencyActive: agency.status === 'ACTIVE' && !agency.archived_at,
          row: rows.get(agency.id) ?? null,
          counts: vehicleCounts.get(agency.id) ?? { CAR: 0, MOTORCYCLE: 0 },
          plans,
        })
    );
  }

  /**
   * Statistiques financières d'abonnement, calculées en base par admin_subscription_statistics()
   * (migration 20261123000200) : aucune agence, aucun abonnement ni aucun véhicule n'est chargé ici.
   * Revenu mensuel récurrent : seuls les abonnements réels ACTIVE ou TRIAL d'agences actives (une formule
   * déduite de la flotte n'est pas un revenu). Appelée avec la session : la base revérifie agencies.read.
   */
  async getSubscriptionStats(): Promise<SubscriptionStats> {
    const supabase = await createClient();
    if (!supabase) throw new Error('Statistiques d’abonnement indisponibles : base de données non configurée.');
    const { data, error } = await supabase.rpc('admin_subscription_statistics');
    if (error) throw new Error(`Statistiques d’abonnement illisibles : ${error.message}`);
    return parseSubscriptionStats(data);
  }
}

/** Lecture validée de admin_subscription_statistics() : une valeur non numérique lève une erreur (jamais un faux zéro) */
export function parseSubscriptionStats(value: unknown): SubscriptionStats {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Statistiques d’abonnement invalides.');
  }
  const source = value as Record<string, unknown>;
  const count = (raw: unknown, field: string): number => {
    const parsed = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (typeof parsed !== 'number' || !Number.isFinite(parsed)) throw new Error(`Statistiques d’abonnement invalides (${field}).`);
    return parsed;
  };
  const plans = Array.isArray(source.plansDistribution) ? source.plansDistribution : [];
  return {
    monthlyRecurringRevenue: count(source.monthlyRecurringRevenue, 'monthlyRecurringRevenue'),
    activeSubscribers: count(source.activeSubscribers, 'activeSubscribers'),
    totalAgencies: count(source.totalAgencies, 'totalAgencies'),
    fleetCapacityTotal: count(source.fleetCapacityTotal, 'fleetCapacityTotal'),
    plansDistribution: plans.map((entry, index) => {
      const plan = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
      return {
        slug: String(plan.slug ?? ''),
        planName: String(plan.planName ?? plan.slug ?? 'Formule'),
        count: count(plan.count, `plansDistribution[${index}].count`),
        revenue: count(plan.revenue, `plansDistribution[${index}].revenue`),
      };
    }),
  };
}

export const subscriptionService = new SubscriptionService();
