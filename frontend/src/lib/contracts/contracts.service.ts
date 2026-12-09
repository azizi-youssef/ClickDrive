import { logger } from '@/lib/observability/logger';
import { requireServiceRoleClient } from '@/lib/supabase/privileged';
import { createClient } from '@/lib/supabase/server';
import { ContractServiceError, dbFailure, failFromCode } from './service-shared';

/**
 * Contrats d'une agence : création idempotente pour une réservation, liste et détail.
 * Lectures sous la session de l'utilisateur (RLS : contracts.read) ; l'instantané des données client n'est jamais lisible
 * par une session (colonne non accordée). La création passe par une fonction SQL qui revérifie l'acteur.
 */

const LIST_COLUMNS =
  'id, booking_id, template_id, template_version_id, contract_reference, status, missing_fields, generation_count, generated_file_sha256, generated_at, signed_at, voided_at, last_error_code, created_at, updated_at';

export type ContractSummary = {
  id: string;
  bookingId: string;
  templateId: string;
  templateVersionId: string;
  reference: string;
  status: string;
  missingFields: string[];
  generationCount: number;
  generatedFileSha256: string | null;
  generatedAt: string | null;
  signedAt: string | null;
  voidedAt: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

function toSummary(row: Record<string, unknown>): ContractSummary {
  return {
    id: row.id as string,
    bookingId: row.booking_id as string,
    templateId: row.template_id as string,
    templateVersionId: row.template_version_id as string,
    reference: row.contract_reference as string,
    status: row.status as string,
    missingFields: (row.missing_fields as string[] | null) ?? [],
    generationCount: Number(row.generation_count) || 0,
    generatedFileSha256: (row.generated_file_sha256 as string | null) ?? null,
    generatedAt: (row.generated_at as string | null) ?? null,
    signedAt: (row.signed_at as string | null) ?? null,
    voidedAt: (row.voided_at as string | null) ?? null,
    lastErrorCode: (row.last_error_code as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export const contractsService = {
  /**
   * Crée (ou retrouve) le contrat d'une réservation. La réservation DOIT appartenir à l'agence de l'URL : sinon « introuvable »,
   * même si l'utilisateur est membre d'une autre agence qui la possède. Rejouer l'appel renvoie le même contrat.
   */
  async create(input: { agencyId: string; actorId: string; bookingId: string; language?: string | null; idempotencyKey?: string | null }) {
    const supabase = await requireServiceRoleClient('contracts.create');
    const { data: booking, error: lookupError } = await supabase
      .from('bookings')
      .select('id')
      .eq('id', input.bookingId)
      .eq('agency_id', input.agencyId)
      .maybeSingle();
    if (lookupError) throw dbFailure('lecture de la réservation', lookupError);
    if (!booking) throw new ContractServiceError(404, 'not_found', 'Réservation introuvable.');

    const { data, error } = await supabase.rpc('contract_create_for_booking', {
      p_booking_id: input.bookingId,
      p_actor_id: input.actorId,
      p_idempotency_key: input.idempotencyKey ?? null,
      p_language: input.language ?? null,
    });
    if (error) throw dbFailure('création du contrat', error);
    const result = (data ?? {}) as { ok?: boolean; code?: string; created?: boolean; contractId?: string; status?: string; reference?: string };
    if (!result.ok) failFromCode(result.code);
    return { contractId: String(result.contractId), reference: String(result.reference), status: String(result.status), created: Boolean(result.created) };
  },

  async list(agencyId: string, filters: { bookingId?: string; status?: string; limit?: number } = {}): Promise<ContractSummary[]> {
    const supabase = await createClient();
    if (!supabase) throw new ContractServiceError(503, 'UNAVAILABLE', 'Service indisponible.');
    let query = supabase
      .from('contracts')
      .select(LIST_COLUMNS)
      .eq('agency_id', agencyId)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(filters.limit ?? 50, 1), 200));
    if (filters.bookingId) query = query.eq('booking_id', filters.bookingId);
    if (filters.status) query = query.eq('status', filters.status);
    const { data, error } = await query;
    if (error) {
      logger.error('contracts.lecture_des_contrats_impossible', { error });
      throw new ContractServiceError(500, 'READ_FAILED', 'Les contrats n’ont pas pu être chargés.');
    }
    return (data ?? []).map((row) => toSummary(row as Record<string, unknown>));
  },

  /** Contrat + historique des événements (sans donnée personnelle) ; l'état d'avancement du modèle utilisé */
  async get(agencyId: string, contractId: string) {
    const supabase = await createClient();
    if (!supabase) throw new ContractServiceError(503, 'UNAVAILABLE', 'Service indisponible.');
    const [contract, events] = await Promise.all([
      supabase.from('contracts').select(LIST_COLUMNS).eq('id', contractId).eq('agency_id', agencyId).maybeSingle(),
      supabase
        .from('contract_events')
        .select('id, event_type, from_status, to_status, actor_id, metadata, created_at')
        .eq('contract_id', contractId)
        .eq('agency_id', agencyId)
        .order('created_at', { ascending: true }),
    ]);
    if (contract.error || events.error) {
      logger.error('contracts.lecture_du_contrat_impossible', { detail: (contract.error ?? events.error)?.message });
      throw new ContractServiceError(500, 'READ_FAILED', 'Le contrat n’a pas pu être chargé.');
    }
    if (!contract.data) throw new ContractServiceError(404, 'not_found', 'Contrat introuvable.');
    const row = contract.data as Record<string, unknown>;
    // Modèle lu à part (pas de jointure automatique : clés étrangères composites)
    const templateQuery = await supabase.from('agency_contract_templates').select('name, vehicle_type, language').eq('id', row.template_id as string).eq('agency_id', agencyId).maybeSingle();
    const template = (templateQuery.data ?? null) as { name: string; vehicle_type: string; language: string } | null;
    return {
      ...toSummary(row),
      template: template ? { name: template.name, vehicleType: template.vehicle_type, language: template.language } : null,
      events: (events.data ?? []).map((event) => ({
        id: event.id as string,
        type: event.event_type as string,
        from: (event.from_status as string | null) ?? null,
        to: (event.to_status as string | null) ?? null,
        actorId: (event.actor_id as string | null) ?? null,
        metadata: event.metadata as Record<string, unknown>,
        at: event.created_at as string,
      })),
    };
  },
};
