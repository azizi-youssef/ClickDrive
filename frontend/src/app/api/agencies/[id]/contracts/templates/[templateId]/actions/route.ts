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
import { templateActionSchema, uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; templateId: string }> };

export const dynamic = 'force-dynamic';

/**
 * Actions sur un modèle : finaliser une version (irréversible), activer, désactiver, archiver, abandonner un brouillon.
 * Corps JSON { action, versionId? } ; contracts.manage. Chaque action revérifie l'agence et le droit côté base.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, templateId: rawTemplateId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.manage', {
    mutating: true,
    rateKey: 'contracts-action',
    limit: 60,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  const templateId = uuidSchema.safeParse(rawTemplateId);
  if (!templateId.success) return jsonFailure('Modèle introuvable.', 404);

  const body: unknown = await request.json().catch(() => null);
  const parsed = templateActionSchema.safeParse(body);
  if (!parsed.success) return jsonFailure('Action invalide.', 422);

  const action = parsed.data;
  const { agencyId, userId } = guard;
  try {
    switch (action.action) {
      case 'finalize':
        await contractTemplatesService.finalize(agencyId, userId, templateId.data, action.versionId);
        break;
      case 'activate':
        await contractTemplatesService.activate(agencyId, userId, templateId.data, action.versionId);
        break;
      case 'deactivate':
        await contractTemplatesService.deactivate(agencyId, userId, templateId.data);
        break;
      case 'archive':
        await contractTemplatesService.archive(agencyId, userId, templateId.data);
        break;
      case 'discard_draft':
        await contractTemplatesService.discardDraft(agencyId, userId, templateId.data, action.versionId);
        break;
    }
    return jsonOk({ action: action.action });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/actions POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/actions', handlePost);
