import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { configurationService } from '@/lib/contracts/configuration.service';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
} from '@/lib/contracts/route-helpers';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; templateId: string; versionId: string }> };

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 256 * 1024;

/** Configuration d'une version (correspondances, clauses, personnalisation) et registre des champs : contracts.read, lecture sous RLS */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, templateId, versionId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', {
    mutating: false,
    rateKey: 'contracts-read',
    limit: 120,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(templateId).success || !uuidSchema.safeParse(versionId).success) return jsonFailure('Version introuvable.', 404);

  try {
    return jsonOk({ data: await configurationService.get(guard.agencyId, templateId, versionId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration GET');
  }
}

/**
 * Remplace la configuration d'un BROUILLON : { mappings, clauses, customization }. Refusé sur une version finalisée.
 * Les chemins de données sont validés contre la liste blanche ; une clause d'origine modifiée exige `confirmModification`.
 */
async function handlePut(request: NextRequest, context: RouteContext) {
  const { id, templateId, versionId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.manage', {
    mutating: true,
    rateKey: 'contracts-configure',
    limit: 60,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(templateId).success || !uuidSchema.safeParse(versionId).success) return jsonFailure('Version introuvable.', 404);

  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return jsonFailure('La configuration est trop volumineuse.', 413);
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object') return jsonFailure('Corps de requête invalide.', 400);

  try {
    const saved = await configurationService.save(guard.agencyId, guard.userId, templateId, versionId, body);
    return jsonOk({ data: saved });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration PUT');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration', handleGet);
export const PUT = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration', handlePut);
