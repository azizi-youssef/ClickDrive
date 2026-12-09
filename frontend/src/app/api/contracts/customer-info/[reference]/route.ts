import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyBookingLink } from '@/lib/auth/booking-access-link';
import { ContractServiceError } from '@/lib/contracts/service-shared';
import { customerInfoService } from '@/lib/contracts/customer-info.service';
import { serverError } from '@/lib/api/server-error';
import { checkDistributedRateLimit, checkRateLimit, clientIpFromRequest } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const REFERENCE_PATTERN = /^[A-Z0-9#-]{4,40}$/;
const MAX_BODY_BYTES = 8 * 1024;

const bodySchema = z
  .object({
    exp: z.string().regex(/^\d{1,12}$/),
    sig: z.string().min(20).max(200),
    values: z.record(z.string().max(80), z.string().max(400)),
  })
  .strict();

function failure(message: string, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return NextResponse.json({ success: false, error: message, ...extra }, { status, headers: { ...NO_STORE, ...headers } });
}

/** Lien invalide, expiré ou référence inconnue : une seule réponse, pour ne rien révéler sur l'existence d'un dossier */
const invalidLink = () => failure('Lien invalide ou expiré.', 403);

async function limited(request: NextRequest, scope: string, limit: number, windowMs: number): Promise<NextResponse | null> {
  const key = `contract-info-${scope}:${clientIpFromRequest(request)}`;
  const distributed = await checkDistributedRateLimit(key, limit, windowMs).catch(() => null);
  const result = distributed ?? checkRateLimit(key, limit, windowMs);
  return result.ok ? null : failure('Trop de tentatives. Réessayez dans quelques instants.', 429, {}, { 'Retry-After': String(result.retryAfterSec) });
}

function normalize(raw: string): string {
  return decodeURIComponent(raw).trim().toUpperCase();
}

/**
 * Informations demandées au client pour son contrat (sans compte : l'accès est le lien signé « contract » reçu par e-mail).
 * Ne renvoie que des LIBELLÉS de champs à compléter, jamais une valeur déjà enregistrée.
 */
async function handleGet(request: NextRequest, context: { params: Promise<{ reference: string }> }) {
  try {
    const tooMany = await limited(request, 'read', 30, 60_000);
    if (tooMany) return tooMany;

    const reference = normalize((await context.params).reference);
    const exp = request.nextUrl.searchParams.get('exp');
    const sig = request.nextUrl.searchParams.get('sig');
    if (!REFERENCE_PATTERN.test(reference) || !verifyBookingLink('contract', reference, exp, sig)) return invalidLink();

    try {
      return NextResponse.json({ success: true, data: await customerInfoService.getRequest(reference) }, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof ContractServiceError && error.status === 404) return invalidLink();
      throw error;
    }
  } catch (error) {
    return serverError(error, '/api/contracts/customer-info GET');
  }
}

/** Saisie des informations demandées : { exp, sig, values: { "customer.passport_number": "…" } } ; seuls les champs demandés sont acceptés */
async function handlePost(request: NextRequest, context: { params: Promise<{ reference: string }> }) {
  try {
    if (request.headers.get('origin') !== request.nextUrl.origin) return failure('Origine de la requête non autorisée.', 403);
    const tooMany = await limited(request, 'write', 10, 10 * 60_000);
    if (tooMany) return tooMany;

    const length = Number(request.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) return failure('Requête trop volumineuse.', 413);

    const reference = normalize((await context.params).reference);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!REFERENCE_PATTERN.test(reference) || !parsed.success) return failure('Requête invalide.', 422);
    if (!verifyBookingLink('contract', reference, parsed.data.exp, parsed.data.sig)) return invalidLink();

    try {
      const result = await customerInfoService.submitByCustomer(reference, parsed.data.values);
      return NextResponse.json({ success: true, data: result }, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof ContractServiceError) {
        if (error.status === 404) return invalidLink();
        return failure(error.message, error.status, { code: error.code, ...(error.details ? { details: error.details } : {}) });
      }
      throw error;
    }
  } catch (error) {
    return serverError(error, '/api/contracts/customer-info POST');
  }
}

export const GET = withObservability('/api/contracts/customer-info/[reference]', handleGet);
export const POST = withObservability('/api/contracts/customer-info/[reference]', handlePost);
