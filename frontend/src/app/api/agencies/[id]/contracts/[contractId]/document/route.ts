import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authorizeContractRequest, contractErrorResponse, isGuardResponse, jsonFailure } from '@/lib/contracts/route-helpers';
import { signatureService } from '@/lib/contracts/signature.service';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; contractId: string }> };

export const dynamic = 'force-dynamic';

const querySchema = z.object({ kind: z.enum(['generated', 'signed']).default('generated'), download: z.enum(['0', '1']).default('0') });

/**
 * Document du contrat servi par l'application elle-même (même origine) : permet l'aperçu et l'impression dans l'espace agence,
 * ce qu'une URL signée de stockage ne permet pas dans un cadre. Droit contracts.read, contrôlé à chaque lecture, jamais mis en cache.
 */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', { mutating: false, rateKey: 'contracts-document', limit: 60, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  const query = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return jsonFailure('Demande invalide.', 422);

  try {
    const file = await signatureService.document(guard.agencyId, contractId, query.data.kind);
    const disposition = query.data.download === '1' || !file.contentType.includes('pdf') ? 'attachment' : 'inline';
    return new NextResponse(Buffer.from(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `${disposition}; filename="${file.fileName}"`,
        'Content-Length': String(file.bytes.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/document GET');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/[contractId]/document', handleGet);
