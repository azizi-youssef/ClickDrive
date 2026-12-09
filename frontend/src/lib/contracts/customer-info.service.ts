import { logger } from '@/lib/observability/logger';
import { moroccoToday } from '@/lib/date/morocco';
import { signedBookingLink } from '@/lib/auth/booking-access-link';
import { deliverableCustomerEmail } from '@/lib/bookings/customer-email';
import { sendEmail } from '@/lib/email/send';
import { contractInfoRequestEmail } from '@/lib/email/templates';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { prepareResolution } from './configuration.service';
import { COLLECTIBLE_FIELDS, collectibleField, validateCollectible, type CollectibleField, type FieldErrorCode } from './customer-info-fields';
import { CUSTOMER_INFO_COPY, copyLocale, type CopyLocale } from './customer-info-copy';
import { generationService } from './generation.service';
import { ContractServiceError, dbFailure, failFromCode } from './service-shared';

/**
 * Informations complémentaires du contrat : demande au client, saisie par le client (lien signé, sans compte) ou par l'agence.
 *
 * Règles :
 *  - seuls les champs OBLIGATOIRES du modèle qui MANQUENT réellement et qui font partie de la liste fermée des champs collectables
 *    sont demandés ; toute autre clé envoyée est refusée ;
 *  - aucune valeur existante n'est jamais renvoyée au client (la page ne montre que les libellés demandés) ;
 *  - la saisie n'est possible que tant que le contrat attend ses informations ;
 *  - la réévaluation qui suit est faite par le serveur (acteur « système ») : le contrat devient « prêt pour la génération »,
 *    la génération du document reste une action de l'agence.
 */

const REQUEST_COOLDOWN_MINUTES = 10;
const COLLECTING = new Set(['PENDING_CUSTOMER_INFO', 'READY_FOR_GENERATION']);

type Context = {
  booking: { id: string; agencyId: string; reference: string; customerName: string; customerEmail: string | null; locale: CopyLocale; rentalEnd: string | null };
  agencyName: string;
  contract: { id: string; status: string; templateVersionId: string };
};

async function contextForBooking(booking: Record<string, unknown>, agencyId: string): Promise<Context> {
  const supabase = await requireServiceRoleClient('contracts.customer_info.context');
  const [agency, contract] = await Promise.all([
    supabase.from('agencies').select('name').eq('id', agencyId).maybeSingle(),
    supabase.from('contracts').select('id, status, template_version_id').eq('booking_id', booking.id as string).eq('agency_id', agencyId).neq('status', 'VOIDED').maybeSingle(),
  ]);
  const failure = agency.error ?? contract.error;
  if (failure) throw dbFailure('lecture du contrat', failure);
  if (!agency.data || !contract.data) throw new ContractServiceError(404, 'not_found', 'Dossier introuvable.');
  return {
    booking: {
      id: booking.id as string,
      agencyId,
      reference: String(booking.reference ?? booking.booking_ref ?? ''),
      customerName: String(booking.customer_name ?? ''),
      customerEmail: deliverableCustomerEmail(booking.customer_email as string | null),
      locale: copyLocale(booking.customer_locale as string | null),
      rentalEnd: (booking.end_date as string | null) ?? null,
    },
    agencyName: String(agency.data.name),
    contract: { id: contract.data.id as string, status: contract.data.status as string, templateVersionId: contract.data.template_version_id as string },
  };
}

const BOOKING_COLUMNS = 'id, agency_id, reference, booking_ref, customer_name, customer_email, customer_locale, end_date';

/** Dossier d'un client depuis la référence de son lien signé ; introuvable = même réponse pour toute référence inconnue */
async function contextByReference(reference: string): Promise<Context> {
  if (!/^[A-Z0-9#-]{4,40}$/.test(reference)) throw new ContractServiceError(404, 'not_found', 'Dossier introuvable.');
  const supabase = await requireServiceRoleClient('contracts.customer_info.lookup');
  const { data, error } = await supabase.from('bookings').select(BOOKING_COLUMNS).or(`reference.eq.${reference},booking_ref.eq.${reference}`).maybeSingle();
  if (error) throw dbFailure('lecture de la réservation', error);
  if (!data) throw new ContractServiceError(404, 'not_found', 'Dossier introuvable.');
  return contextForBooking(data as Record<string, unknown>, data.agency_id as string);
}

async function contextByContract(agencyId: string, contractId: string): Promise<Context> {
  const supabase = await requireServiceRoleClient('contracts.customer_info.lookup');
  const { data: contract, error } = await supabase.from('contracts').select('booking_id').eq('id', contractId).eq('agency_id', agencyId).maybeSingle();
  if (error) throw dbFailure('lecture du contrat', error);
  if (!contract) throw new ContractServiceError(404, 'not_found', 'Contrat introuvable.');
  const { data: booking, error: bookingError } = await supabase.from('bookings').select(BOOKING_COLUMNS).eq('id', contract.booking_id as string).eq('agency_id', agencyId).maybeSingle();
  if (bookingError) throw dbFailure('lecture de la réservation', bookingError);
  if (!booking) throw new ContractServiceError(404, 'not_found', 'Contrat introuvable.');
  return contextForBooking(booking as Record<string, unknown>, agencyId);
}

/** Champs que le contrat exige, qui manquent, et que le client peut compléter ; `blockedByAgency` : d'autres manques ne dépendent pas de lui */
async function requestedFields(ctx: Context): Promise<{ fields: CollectibleField[]; blockedByAgency: boolean }> {
  const prepared = await prepareResolution({ agencyId: ctx.booking.agencyId, versionId: ctx.contract.templateVersionId, bookingId: ctx.booking.id });
  const seen = new Set<string>();
  const fields: CollectibleField[] = [];
  let blockedByAgency = false;
  for (const missing of prepared.resolved.missingRequired) {
    const field = collectibleField(missing.sourcePath);
    if (!field) {
      blockedByAgency = true;
      continue;
    }
    if (!seen.has(field.path)) {
      seen.add(field.path);
      fields.push(field);
    }
  }
  // Ordre stable : celui du registre
  fields.sort((a, b) => COLLECTIBLE_FIELDS.indexOf(a) - COLLECTIBLE_FIELDS.indexOf(b));
  return { fields, blockedByAgency };
}

export type CustomerInfoRequest = {
  reference: string;
  locale: CopyLocale;
  agencyName: string;
  status: string;
  closed: boolean;
  blockedByAgency: boolean;
  fields: Array<{ path: string; kind: 'text' | 'date'; maxLength: number; autoComplete?: string; label: string; hint?: string }>;
};

function describeFields(fields: CollectibleField[], locale: CopyLocale) {
  const copy = CUSTOMER_INFO_COPY[locale].fields;
  return fields.map((field) => ({
    path: field.path,
    kind: field.kind,
    maxLength: field.maxLength,
    autoComplete: field.autoComplete,
    label: copy[field.path]?.label ?? field.path,
    hint: copy[field.path]?.hint,
  }));
}

function toRequest(ctx: Context, requested: { fields: CollectibleField[]; blockedByAgency: boolean } | null): CustomerInfoRequest {
  const collecting = COLLECTING.has(ctx.contract.status);
  return {
    reference: ctx.booking.reference,
    locale: ctx.booking.locale,
    agencyName: ctx.agencyName,
    status: ctx.contract.status,
    closed: !collecting || !requested || requested.fields.length === 0,
    blockedByAgency: requested?.blockedByAgency ?? false,
    fields: requested ? describeFields(requested.fields, ctx.booking.locale) : [],
  };
}

export type SubmissionResult = { status: string; saved: number; request: CustomerInfoRequest };

async function applySubmission(ctx: Context, values: unknown, by: 'CUSTOMER' | 'AGENCY', actorId: string | null): Promise<SubmissionResult> {
  if (!COLLECTING.has(ctx.contract.status)) failFromCode('contract_not_collecting');
  if (typeof values !== 'object' || values === null || Array.isArray(values)) throw new ContractServiceError(422, 'VALIDATION_FAILED', 'Requête invalide.');
  const entries = Object.entries(values as Record<string, unknown>);
  if (entries.length === 0 || entries.length > COLLECTIBLE_FIELDS.length) throw new ContractServiceError(422, 'VALIDATION_FAILED', 'Requête invalide.');

  const requested = await requestedFields(ctx);
  const allowed = new Set(requested.fields.map((field) => field.path));
  const today = moroccoToday();

  const errors: Record<string, FieldErrorCode | 'NOT_REQUESTED'> = {};
  const details: Record<string, string> = {};
  const bookingFields: Record<string, string> = {};
  for (const [path, raw] of entries) {
    if (!allowed.has(path)) {
      errors[path] = 'NOT_REQUESTED';
      continue;
    }
    const result = validateCollectible(path, raw, { today, rentalEnd: ctx.booking.rentalEnd });
    if (!result.ok) {
      errors[path] = result.code;
      continue;
    }
    const field = collectibleField(path)!;
    (field.target === 'details' ? details : bookingFields)[field.key] = result.value;
  }
  if (Object.keys(errors).length > 0) {
    throw new ContractServiceError(422, 'VALIDATION_FAILED', 'Certaines informations sont invalides.', { errors });
  }

  const supabase = await requireServiceRoleClient('contracts.customer_info.submit');
  const { data, error } = await supabase.rpc('contract_submit_customer_info', {
    p_booking_id: ctx.booking.id,
    p_details: details,
    p_booking_fields: bookingFields,
    p_provided_by: by,
    p_actor_id: actorId,
  });
  if (error) throw dbFailure('enregistrement des informations', error);
  const result = (data ?? {}) as { ok?: boolean; code?: string };
  if (!result.ok) failFromCode(result.code);

  // Réévaluation par le serveur : le contrat passe à « prêt » si plus rien ne manque ; sinon la liste des manques est mise à jour
  let status = ctx.contract.status;
  try {
    status = (await generationService.evaluate(ctx.booking.agencyId, null, ctx.contract.id)).status;
  } catch (evaluationError) {
    logger.error('contracts.reevaluation_apres_saisie_impossible', { detail: evaluationError instanceof ContractServiceError ? evaluationError.code : 'erreur' });
  }
  const refreshed = { ...ctx, contract: { ...ctx.contract, status } };
  const remaining = COLLECTING.has(status) ? await requestedFields(refreshed).catch(() => null) : null;
  return { status, saved: entries.length, request: toRequest(refreshed, remaining) };
}

export const customerInfoService = {
  /** Champs demandés au client d'une réservation (depuis son lien signé, déjà vérifié par la route) */
  async getRequest(reference: string): Promise<CustomerInfoRequest> {
    const ctx = await contextByReference(reference);
    if (!COLLECTING.has(ctx.contract.status)) return toRequest(ctx, null);
    return toRequest(ctx, await requestedFields(ctx));
  },

  submitByCustomer: async (reference: string, values: unknown): Promise<SubmissionResult> => applySubmission(await contextByReference(reference), values, 'CUSTOMER', null),

  /** Champs demandés pour un contrat, vus par l'agence (libellés seulement, jamais de valeur d'identité) */
  async getRequestForAgency(agencyId: string, contractId: string): Promise<CustomerInfoRequest> {
    const ctx = await contextByContract(agencyId, contractId);
    if (!COLLECTING.has(ctx.contract.status)) return toRequest(ctx, null);
    return toRequest(ctx, await requestedFields(ctx));
  },

  /** L'agence saisit les informations à la place du client (comptoir, téléphone) : droit contracts.generate revérifié en base */
  async submitByAgency(agencyId: string, actorId: string, contractId: string, values: unknown): Promise<SubmissionResult> {
    return applySubmission(await contextByContract(agencyId, contractId), values, 'AGENCY', actorId);
  },

  /**
   * Envoie au client le lien signé pour compléter ses informations (e-mail dans la langue de la réservation). Jamais plus d'un envoi
   * toutes les 10 minutes par contrat ; l'envoi est journalisé (événement sans donnée personnelle).
   */
  async requestFromCustomer(agencyId: string, actorId: string | null, contractId: string, appUrl: string) {
    const ctx = await contextByContract(agencyId, contractId);
    if (!COLLECTING.has(ctx.contract.status)) failFromCode('contract_not_collecting');
    const { fields } = await requestedFields(ctx);
    if (fields.length === 0) return { sent: false as const, reason: 'NOTHING_TO_COLLECT' as const };
    if (!ctx.booking.customerEmail) return { sent: false as const, reason: 'NO_EMAIL' as const };

    const supabase = await requireServiceRoleClient('contracts.customer_info.request');
    const { data: last, error: lastError } = await supabase
      .from('contract_events')
      .select('created_at')
      .eq('contract_id', contractId)
      .eq('event_type', 'CUSTOMER_INFO_REQUESTED')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw dbFailure('lecture de l’historique', lastError);
    if (last && Date.now() - new Date(last.created_at as string).getTime() < REQUEST_COOLDOWN_MINUTES * 60_000) {
      return { sent: false as const, reason: 'RECENTLY_REQUESTED' as const };
    }

    const path = signedBookingLink('contract', ctx.booking.reference);
    if (!path) return { sent: false as const, reason: 'LINK_UNAVAILABLE' as const };

    const message = contractInfoRequestEmail({
      customerName: ctx.booking.customerName,
      agencyName: ctx.agencyName,
      reference: ctx.booking.reference,
      fieldLabels: describeFields(fields, ctx.booking.locale).map((field) => field.label),
      url: `${appUrl}${path}`,
      locale: ctx.booking.locale,
    });
    const result = await sendEmail({ to: ctx.booking.customerEmail, ...message });
    if (result.status !== 'sent') return { sent: false as const, reason: result.status === 'skipped' ? ('EMAIL_NOT_CONFIGURED' as const) : ('EMAIL_FAILED' as const) };

    const { error: logError } = await supabase.rpc('contract_log_event', {
      p_contract_id: contractId,
      p_actor_id: actorId,
      p_event_type: 'CUSTOMER_INFO_REQUESTED',
      p_metadata: { channel: 'email', fields: fields.length },
    });
    if (logError) logger.error('contracts.journalisation_de_la_demande_impossible', { error: logError });
    return { sent: true as const };
  },
};
