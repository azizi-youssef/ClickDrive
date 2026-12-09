import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { contractsService } from '@/lib/contracts/contracts.service';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
} from '@/lib/contracts/route-helpers';
import { CONTRACT_LANGUAGES, uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

const STATUSES = [
  'PENDING_CUSTOMER_INFO',
  'READY_FOR_GENERATION',
  'GENERATING',
  'GENERATED',
  'UNDER_REVIEW',
  'READY_FOR_SIGNATURE',
  'SIGNED',
  'ARCHIVED',
  'VOIDED',
] as const;

const createSchema = z.object({ bookingId: uuidSchema, language: z.enum(CONTRACT_LANGUAGES).optional() }).strict();

/** Contrats de l'agence (contracts.read, lecture sous RLS) ; filtres : bookingId, status, limit */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', { mutating: false, rateKey: 'contracts-read', limit: 120, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;

  const params = request.nextUrl.searchParams;
  const bookingId = params.get('bookingId');
  const status = params.get('status');
  if (bookingId && !uuidSchema.safeParse(bookingId).success) return jsonFailure('Réservation invalide.', 422);
  if (status && !(STATUSES as readonly string[]).includes(status)) return jsonFailure('Statut invalide.', 422);

  try {
    const data = await contractsService.list(guard.agencyId, {
      bookingId: bookingId ?? undefined,
      status: status ?? undefined,
      limit: Number(params.get('limit')) || undefined,
    });
    return jsonOk({ data });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts GET');
  }
}

/**
 * Crée le contrat d'une réservation de l'agence (idempotent : le même appel renvoie le même contrat). Corps { bookingId, language? } ;
 * en-tête facultatif « Idempotency-Key ». Le modèle est choisi par la règle explicite (type de véhicule + langue), jamais arbitrairement.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', { mutating: true, rateKey: 'contracts-create', limit: 30, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Requête invalide.', 422);
  const key = request.headers.get('idempotency-key');
  if (key !== null && !/^[A-Za-z0-9_.:-]{8,120}$/.test(key)) return jsonFailure('Clé d’idempotence invalide.', 422);

  try {
    const created = await contractsService.create({
      agencyId: guard.agencyId,
      actorId: guard.userId,
      bookingId: parsed.data.bookingId,
      language: parsed.data.language,
      idempotencyKey: key,
    });
    return jsonOk({ data: created }, created.created ? 201 : 200);
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts POST');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts', handleGet);
export const POST = withObservability('/api/agencies/[id]/contracts', handlePost);
