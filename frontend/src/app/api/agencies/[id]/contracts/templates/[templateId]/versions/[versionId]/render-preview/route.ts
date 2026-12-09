import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { renderPreview } from '@/lib/contracts/render-preview.service';
import { authorizeContractRequest, contractErrorResponse, isGuardResponse, jsonFailure } from '@/lib/contracts/route-helpers';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; templateId: string; versionId: string }> };

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const bodySchema = z.object({ bookingId: uuidSchema }).strict();

/**
 * Rendu d'essai complet d'une version sur une réservation réelle de l'agence (contracts.generate). Le document est renvoyé
 * directement, sans être enregistré : aucun contrat, fichier ou événement n'est créé. Problèmes de remplissage : 422 avec la liste.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, templateId, versionId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', { mutating: true, rateKey: 'contracts-render-preview', limit: 15, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(templateId).success || !uuidSchema.safeParse(versionId).success) return jsonFailure('Version introuvable.', 404);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Réservation invalide.', 422);

  try {
    const result = await renderPreview(guard.agencyId, templateId, versionId, parsed.data.bookingId);
    if (result.kind === 'issues') {
      return jsonFailure('Certains champs ne peuvent pas être imprimés dans ce modèle.', 422, { code: 'FILL_ISSUES', details: { issues: result.issues } });
    }
    return new NextResponse(Buffer.from(result.bytes), {
      status: 200,
      headers: {
        'Content-Type': result.contentType,
        'Content-Disposition': `inline; filename="${result.fileName}"`,
        'Content-Length': String(result.bytes.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Contract-Missing-Count': String(result.missingCount),
      },
    });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/render-preview POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/render-preview', handlePost);
