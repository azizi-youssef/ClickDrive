import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { contractsService } from '@/lib/contracts/contracts.service';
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

/** Détail d'un contrat et historique de ses événements (contracts.read, lecture sous RLS ; aucune donnée d'identité) */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', { mutating: false, rateKey: 'contracts-read', limit: 120, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  try {
    return jsonOk({ data: await contractsService.get(guard.agencyId, contractId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId] GET');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/[contractId]', handleGet);
