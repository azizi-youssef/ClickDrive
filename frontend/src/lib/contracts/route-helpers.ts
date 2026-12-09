import { logger } from '@/lib/observability/logger';
import { NextRequest, NextResponse } from 'next/server';
import type { AccessPermission } from '@clickdrive/shared/roles';
import { serverError } from '@/lib/api/server-error';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { checkDistributedRateLimit, checkRateLimit } from '@/lib/rate-limit';
import { uuidSchema } from '@/lib/validations/contracts';
import { MAX_TEMPLATE_BYTES } from './file-validation';
import { ContractServiceError } from './service-shared';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function jsonFailure(message: string, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return NextResponse.json({ success: false, error: message, ...extra }, { status, headers: { ...NO_STORE, ...headers } });
}

export function jsonOk(body: Record<string, unknown>, status = 200) {
  return NextResponse.json({ success: true, ...body }, { status, headers: NO_STORE });
}

/** Erreur métier du service → réponse claire ; toute autre erreur → 500 neutre (détail journalisé côté serveur) */
export function contractErrorResponse(error: unknown, tag: string): NextResponse {
  if (error instanceof ContractServiceError) {
    return jsonFailure(error.message, error.status, { code: error.code, ...(error.details ? { details: error.details } : {}) });
  }
  return serverError(error, tag);
}

export type ContractRequestContext = { agencyId: string; userId: string };

/**
 * Garde commune des routes de contrats : origine (écritures), identifiant d'agence, session, droit sur l'agence
 * (l'identifiant vient de l'URL mais n'est jamais cru sans vérification de l'appartenance), limitation de débit par utilisateur.
 */
export async function authorizeContractRequest(
  request: NextRequest,
  rawAgencyId: string,
  permission: AccessPermission,
  options: { mutating: boolean; rateKey: string; limit: number; windowMs: number }
): Promise<ContractRequestContext | NextResponse> {
  if (options.mutating && request.headers.get('origin') !== request.nextUrl.origin) {
    return jsonFailure('Origine de la requête non autorisée.', 403);
  }

  const parsed = uuidSchema.safeParse(rawAgencyId);
  if (!parsed.success) return jsonFailure('Agence introuvable.', 404);

  const gate = await requireAgencyPermissionApi(parsed.data, permission);
  if (gate.denied) return gate.denied;

  const key = `${options.rateKey}:${gate.auth.userId}`;
  const distributed = await checkDistributedRateLimit(key, options.limit, options.windowMs).catch((error) => {
    logger.warn('rate_limit.limiteur_partage_indisponible_contrats', { error });
    return null;
  });
  const limited = distributed ?? checkRateLimit(key, options.limit, options.windowMs);
  if (!limited.ok) {
    return jsonFailure('Trop de requêtes. Réessayez dans quelques instants.', 429, {}, { 'Retry-After': String(limited.retryAfterSec) });
  }
  return { agencyId: parsed.data, userId: gate.auth.userId };
}

export function isGuardResponse(value: ContractRequestContext | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}

/** Corps multipart : taille bornée avant lecture, un seul fichier, champs texte renvoyés tels quels pour validation Zod */
export async function readUpload(
  request: NextRequest
): Promise<{ fields: Record<string, string>; file: { bytes: Uint8Array; fileName: string; declaredMime: string } }> {
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_TEMPLATE_BYTES + 64 * 1024) {
    throw new ContractServiceError(413, 'FILE_TOO_LARGE', 'Le fichier dépasse la taille maximale de 4 Mo.');
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ContractServiceError(400, 'FORM_INVALID', 'Formulaire de téléversement invalide.');
  }
  const value = form.get('file');
  if (!(value instanceof File)) throw new ContractServiceError(400, 'FILE_MISSING', 'Sélectionnez un document à importer.');
  if (value.size > MAX_TEMPLATE_BYTES) throw new ContractServiceError(413, 'FILE_TOO_LARGE', 'Le fichier dépasse la taille maximale de 4 Mo.');

  const fields: Record<string, string> = {};
  for (const [key, entry] of form.entries()) {
    if (key !== 'file' && typeof entry === 'string') fields[key] = entry;
  }
  return {
    fields,
    file: { bytes: new Uint8Array(await value.arrayBuffer()), fileName: value.name, declaredMime: value.type },
  };
}
