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
import { templateCreateFieldsSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

/** Modèles de contrat de l'agence et leurs versions (contracts.read ; lecture sous RLS) */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', {
    mutating: false,
    rateKey: 'contracts-read',
    limit: 120,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  try {
    return jsonOk({ data: await contractTemplatesService.list(guard.agencyId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates GET');
  }
}

/**
 * Nouveau modèle : formulaire multipart (file, name, vehicleType, language). Le document est validé sur ses octets
 * (signature réelle, structure, contenu actif), déposé dans le stockage privé, et la version 1 reste un brouillon
 * jusqu'à sa finalisation.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.manage', {
    mutating: true,
    rateKey: 'contracts-upload',
    limit: 20,
    windowMs: 10 * 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  try {
    const { fields, file } = await readUpload(request);
    const parsed = templateCreateFieldsSchema.safeParse(fields);
    if (!parsed.success) return jsonFailure(parsed.error.issues[0]?.message ?? 'Requête invalide.', 422);

    const created = await contractTemplatesService.create({
      agencyId: guard.agencyId,
      actorId: guard.userId,
      ...parsed.data,
      upload: file,
    });
    return jsonOk({ data: created }, 201);
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates POST');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/templates', handleGet);
export const POST = withObservability('/api/agencies/[id]/contracts/templates', handlePost);
