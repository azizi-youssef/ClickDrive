import { apiFail } from '@/lib/api/response';
import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { contactMessageSchema } from '@/lib/validations/contact';
import { agencyApplicationSchema, agencyFieldErrors, buildAgencyMessage } from '@/lib/validations/agency-application';
import { ContactUnavailableError, DuplicateApplicationError, submitContactMessage } from '@/lib/services/contact.service';
import { checkDistributedRateLimit, checkRateLimit, clientIpFromRequest } from '@/lib/rate-limit';

const LIMIT = 5;
const WINDOW_MS = 10 * 60_000;

/** Formulaire /contact : enregistrement réel, alerte à l'équipe et accusé de réception */
async function handlePost(req: NextRequest) {
  try {
    const body: unknown = await req.json().catch(() => null);
    if (typeof body !== 'object' || body === null) {
      return apiFail('Requête invalide.', 400);
    }

    // Champ piège invisible : rempli seulement par les robots
    if ('website' in body && typeof body.website === 'string' && body.website.trim().length > 0) {
      return apiFail('Requête refusée.', 400);
    }

    const ip = clientIpFromRequest(req);
    const distributed = await checkDistributedRateLimit(`contact-post:${ip}`, LIMIT, WINDOW_MS).catch((err) => {
      logger.warn('rate_limit.limiteur_partage_indisponible_pour_api', { error: err });
      return null;
    });
    if (!distributed && process.env.NODE_ENV === 'production') {
      return apiFail('Service momentanément indisponible. Écrivez-nous sur WhatsApp.', 503);
    }
    const limited = distributed ?? checkRateLimit(`contact-post:${ip}`, LIMIT, WINDOW_MS);
    if (!limited.ok) {
      return apiFail('Trop de messages envoyés. Réessayez dans quelques minutes.', 429, { headers: { 'Retry-After': String(limited.retryAfterSec) } });
    }

    const parsed = contactMessageSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? 'Formulaire invalide.',
          fields: Object.fromEntries(parsed.error.issues.map((issue) => [String(issue.path[0] ?? ''), issue.message])),
        },
        { status: 400 }
      );
    }

    let input = parsed.data;
    // Inscription d'agence : champs structurés revalidés ici, message reconstruit côté serveur
    if ('agency' in body && typeof body.agency === 'object' && body.agency !== null) {
      const raw = body as { phone?: unknown; agency: object };
      const agency = agencyApplicationSchema.safeParse({
        ...raw.agency,
        managerName: parsed.data.name,
        email: parsed.data.email,
        phone: typeof raw.phone === 'string' ? raw.phone : '',
      });
      if (!agency.success) {
        const fields = agencyFieldErrors(agency.error);
        return NextResponse.json(
          { success: false, error: Object.values(fields)[0] ?? 'Formulaire invalide.', fields },
          { status: 400 }
        );
      }
      input = {
        ...parsed.data,
        category: 'agency-partner',
        name: agency.data.managerName,
        email: agency.data.email,
        phone: agency.data.phone,
        subject: `Inscription agence : ${agency.data.agencyName}`.slice(0, 150),
        message: buildAgencyMessage(agency.data),
      };
    }

    const result = await submitContactMessage(input);
    return NextResponse.json(
      { success: true, reference: result.reference, acknowledged: result.acknowledged === 'sent' },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof DuplicateApplicationError) {
      return apiFail('Une demande est déjà en cours pour cette adresse e-mail. Notre équipe vous recontactera.', 409);
    }
    if (error instanceof ContactUnavailableError) {
      logger.error('contact.event', { error });
      return apiFail('Envoi impossible pour le moment. Écrivez-nous sur WhatsApp ou par e-mail.', 503);
    }
    return serverError(error, '/api/contact');
  }
}

export const POST = withObservability('/api/contact', handlePost);
