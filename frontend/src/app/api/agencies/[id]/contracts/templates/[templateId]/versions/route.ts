import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
  readUpload,
} from '@/lib/contracts/route-helpers';
import { contractTemplatesService } from '@/lib/contracts/templates.service';
import { templateVersionFieldsSchema, uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; templateId: string }> };

export const dynamic = 'force-dynamic';

/**
 * Nouvelle version (brouillon) d'un modèle existant : formulaire multipart (file, changeSummary?).
 * Les versions finalisées et les contrats déjà générés ne sont jamais modifiés.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, templateId: rawTemplateId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.manage', {
    mutating: true,
    rateKey: 'contracts-upload',
    limit: 20,
    windowMs: 10 * 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  const templateId = uuidSchema.safeParse(rawTemplateId);
  if (!templateId.success) return jsonFailure('Modèle introuvable.', 404);

  try {
    const { fields, file } = await readUpload(request);
    const parsed = templateVersionFieldsSchema.safeParse(fields);
    if (!parsed.success) return jsonFailure(parsed.error.issues[0]?.message ?? 'Requête invalide.', 422);

    const created = await contractTemplatesService.addVersion({
      agencyId: guard.agencyId,
      actorId: guard.userId,
      templateId: templateId.data,
      changeSummary: parsed.data.changeSummary,
      upload: file,
    });
    return jsonOk({ data: created }, 201);
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions', handlePost);
