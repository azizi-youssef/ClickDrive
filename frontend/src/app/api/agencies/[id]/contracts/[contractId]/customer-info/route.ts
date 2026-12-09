import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { customerInfoService } from '@/lib/contracts/customer-info.service';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
} from '@/lib/contracts/route-helpers';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; contractId: string }> };

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ values: z.record(z.string().max(80), z.string().max(400)) }).strict();

/** Informations qui manquent pour ce contrat et que le client peut compléter (libellés seulement, jamais de valeur d'identité) */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', { mutating: false, rateKey: 'contracts-info-read', limit: 60, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);
  try {
    return jsonOk({ data: await customerInfoService.getRequestForAgency(guard.agencyId, contractId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/customer-info GET');
  }
}

/**
 * L'agence saisit à la place du client les informations demandées (comptoir, téléphone) : { values: { chemin: valeur } }.
 * Mêmes champs et mêmes validations que la saisie du client ; la fonction SQL revérifie contracts.generate sur l'agence de la réservation.
 */
async function handlePut(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', { mutating: true, rateKey: 'contracts-info-write', limit: 30, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Requête invalide.', 422);
  try {
    return jsonOk({ data: await customerInfoService.submitByAgency(guard.agencyId, guard.userId, contractId, parsed.data.values) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/customer-info PUT');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/[contractId]/customer-info', handleGet);
export const PUT = withObservability('/api/agencies/[id]/contracts/[contractId]/customer-info', handlePut);
