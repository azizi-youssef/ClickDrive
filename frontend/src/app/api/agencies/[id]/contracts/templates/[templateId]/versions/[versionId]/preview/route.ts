import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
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

const bodySchema = z.object({ bookingId: uuidSchema }).strict();

/**
 * Aperçu de la résolution des champs d'une version pour UNE réservation réelle de l'agence : champs renseignés, champs
 * manquants (obligatoires ou non). Données personnelles masquées. Droit contracts.generate : le contrôle porte sur
 * l'agence de l'URL, et la réservation doit lui appartenir.
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, templateId, versionId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', {
    mutating: true,
    rateKey: 'contracts-preview',
    limit: 30,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(templateId).success || !uuidSchema.safeParse(versionId).success) return jsonFailure('Version introuvable.', 404);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Réservation invalide.', 422);

  try {
    return jsonOk({ data: await configurationService.previewForBooking(guard.agencyId, templateId, versionId, parsed.data.bookingId) });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/preview POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/preview', handlePost);
