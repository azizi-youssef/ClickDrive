import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { customerInfoService } from '@/lib/contracts/customer-info.service';
import { generationService } from '@/lib/contracts/generation.service';
import { queueService } from '@/lib/contracts/queue.service';
import {
  authorizeContractRequest,
  contractErrorResponse,
  isGuardResponse,
  jsonFailure,
  jsonOk,
} from '@/lib/contracts/route-helpers';
import { uuidSchema } from '@/lib/validations/contracts';

type RouteContext = { params: Promise<{ id: string; contractId: string }> };

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('evaluate') }).strict(),
  z.object({ action: z.literal('request_customer_info') }).strict(),
  z.object({ action: z.literal('generate') }).strict(),
  z.object({ action: z.literal('regenerate') }).strict(),
  z.object({ action: z.literal('generate_async') }).strict(),
  z.object({ action: z.literal('regenerate_async') }).strict(),
  z.object({ action: z.literal('jobs') }).strict(),
  z.object({ action: z.literal('mark_review') }).strict(),
  z.object({ action: z.literal('mark_ready_for_signature') }).strict(),
]);

/**
 * Actions sur un contrat (contracts.generate) : vérifier les données (`evaluate`), demander au client ses informations manquantes par e-mail (`request_customer_info`), générer (`generate`, idempotent ; `generate_async` / `regenerate_async` mettent la demande en file, 202, traitée par le travailleur cron ; `jobs` liste les demandes : un contrat déjà
 * généré n'est pas regénéré), regénérer avant signature (`regenerate`), passer en relecture puis prêt pour la signature.
 * La signature, l'annulation et l'archivage relèvent de droits distincts (phase 7).
 */
async function handlePost(request: NextRequest, context: RouteContext) {
  const { id, contractId } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.generate', { mutating: true, rateKey: 'contracts-generate', limit: 20, windowMs: 60_000 });
  if (isGuardResponse(guard)) return guard;
  if (!uuidSchema.safeParse(contractId).success) return jsonFailure('Contrat introuvable.', 404);

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonFailure('Action invalide.', 422);

  const { agencyId, userId } = guard;
  try {
    switch (parsed.data.action) {
      case 'evaluate':
        return jsonOk({ data: await generationService.evaluate(agencyId, userId, contractId) });
      case 'request_customer_info':
        return jsonOk({ data: await customerInfoService.requestFromCustomer(agencyId, userId, contractId, request.nextUrl.origin) });
      case 'generate':
        return jsonOk({ data: await generationService.generate(agencyId, userId, contractId) });
      case 'regenerate':
        return jsonOk({ data: await generationService.generate(agencyId, userId, contractId, { regenerate: true }) });
      case 'generate_async':
      case 'regenerate_async': {
        // Idempotence : la clé fournie par le client (en-tête Idempotency-Key, 8 à 120 caractères) rejoue la même demande
        const header = request.headers.get('idempotency-key')?.trim() ?? '';
        const idempotencyKey = /^[A-Za-z0-9._:-]{8,120}$/.test(header) ? header : null;
        const queued = await queueService.enqueue(agencyId, userId, contractId, { regenerate: parsed.data.action === 'regenerate_async', idempotencyKey });
        return jsonOk({ data: queued }, queued.alreadyGenerated ? 200 : 202);
      }
      case 'jobs':
        return jsonOk({ data: await queueService.listForContract(agencyId, contractId) });
      case 'mark_review':
        return jsonOk({ data: await generationService.advance(agencyId, userId, contractId, 'review') });
      case 'mark_ready_for_signature':
        return jsonOk({ data: await generationService.advance(agencyId, userId, contractId, 'ready_for_signature') });
    }
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/[contractId]/actions POST');
  }
}

export const POST = withObservability('/api/agencies/[id]/contracts/[contractId]/actions', handlePost);
