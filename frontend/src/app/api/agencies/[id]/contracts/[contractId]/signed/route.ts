import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { authorizeContractRequest, contractErrorResponse, isGuardResponse, jsonFailure, jsonOk, readUpload } from '@/lib/contracts/route-helpers';
import { signatureService } from '@/lib/contracts/signature.service';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; contractId: string }> };

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const fieldsSchema = z.object({ confirmed: z.literal('true') }).strict();

/**
 * Dépôt du contrat signé physiquement (contracts.sign). Corps multipart : `file` (PDF) + `confirmed=true`, la confirmation explicite
 * que le document déposé est bien le contrat signé. Un contrat signé n'est jamais remplacé (409).
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.sign', { mutating: true, rateKey: 'contracts-sign', limit: 10, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  try {
    const upload = await readUpload(request);
    const fields = fieldsSchema.safeParse(upload.fields);
    if (!fields.success) return jsonFailure('Confirmez que le document déposé est bien le contrat signé.', 422, { code: 'confirmation_required' });
    const data = await signatureService.confirmSigned({
      agencyId: guard.agencyId,
      actorId: guard.userId,
      contractId,
      confirmed: true,
      file: upload.file,
    });
    return jsonOk({ data });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/signed POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/[contractId]/signed', handlePost);
