import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
} from '@/lib/contracts/route-helpers';
import { contractTemplatesService } from '@/lib/contracts/templates.service';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; templateId: string; versionId: string }> };

export const dynamic = 'force-dynamic';

/**
 * Lien temporaire (60 secondes) vers le document d'origine d'une version, pour l'aperçu ou le téléchargement.
 * Jamais d'URL permanente : le bucket est privé, le lien est émis après contrôle de contracts.read sur l'agence
 * ET de l'appartenance de la version à cette agence.
 */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, templateId, versionId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', {
    mutating: false,
    rateKey: 'contracts-original',
    limit: 60,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  const ids = uuidSchema.safeParse(templateId).success && uuidSchema.safeParse(versionId).success;
  if (!ids) return jsonFailure('Version introuvable.', 404);

  try {
    return jsonOk({ data: await contractTemplatesService.originalUrl(guard.agencyId, templateId, versionId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/original GET');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/original', handleGet);
