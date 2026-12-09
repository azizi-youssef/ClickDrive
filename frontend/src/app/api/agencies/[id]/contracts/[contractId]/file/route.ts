import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { generationService } from '@/lib/contracts/generation.service';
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

/**
 * Lien temporaire (60 s) vers le contrat généré : `?disposition=inline` pour l'aperçu et l'impression dans le navigateur (PDF),
 * `attachment` pour le téléchargement. Jamais d'URL permanente ; émis après contrôle de contracts.read sur l'agence du contrat.
 */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', { mutating: false, rateKey: 'contracts-file', limit: 60, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  const disposition = request.nextUrl.searchParams.get('disposition') ?? 'inline';
  if (disposition !== 'inline' && disposition !== 'attachment') return jsonFailure('Paramètre invalide.', 422);

  try {
    return jsonOk({ data: await generationService.fileUrl(guard.agencyId, contractId, disposition) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/file GET');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/[contractId]/file', handleGet);
