import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { authorizeContractRequest, contractErrorResponse, isGuardResponse, jsonFailure, jsonOk } from '@/lib/contracts/route-helpers';
import { signatureService } from '@/lib/contracts/signature.service';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; contractId: string }> };

export const dynamic = 'force-dynamic';

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('archive') }).strict(),
  z.object({ action: z.literal('void'), reason: z.string().trim().min(3).max(500) }).strict(),
]);

/** Annulation motivée ou archivage (contracts.archive) : l'historique et les fichiers sont conservés, rien n'est supprimé */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.archive', { mutating: true, rateKey: 'contracts-lifecycle', limit: 20, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Indiquez le motif de l’annulation (3 caractères minimum).', 422);

  try {
    const data = await signatureService.lifecycle({
      agencyId: guard.agencyId,
      actorId: guard.userId,
      contractId,
      action: parsed.data.action,
      reason: parsed.data.action === 'void' ? parsed.data.reason : undefined,
    });
    return jsonOk({ data });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/lifecycle POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/[contractId]/lifecycle', handlePost);
