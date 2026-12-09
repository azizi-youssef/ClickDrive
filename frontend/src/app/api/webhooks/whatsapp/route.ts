import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { after, NextRequest, NextResponse } from 'next/server';
import { whatsappService } from '@/lib/services';

export const dynamic = 'force-dynamic';

/**
 * ========================================================================
 * Webhook WhatsApp Business (Meta Graph API)
 * 
 * GET  : Vérification de l'URL du webhook par Meta (hub.challenge)
 * POST : Réception des messages entrants (commandes AIDE / STATUT / ANNULER, sans modification
 *        de réservation) et des accusés de réception/livraison (sent/delivered/read/failed).
 *        Réponse 200 immédiate, traitement après la réponse : Meta renvoie un webhook trop lent,
 *        et les renvois sont dédoublonnés par identifiant de message (whatsapp_messages).
 * ========================================================================
 */

async function handleGet(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const mode = searchParams.get('hub.mode');
    const token = searchParams.get('hub.verify_token');
    const challenge = searchParams.get('hub.challenge');

    const verifiedChallenge = whatsappService.verifyWebhook(mode, token, challenge);

    if (verifiedChallenge) {
      logger.info('whats_app_webhook.verification_du_webhook_meta_reussie');
      return new Response(verifiedChallenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    logger.warn('whats_app_webhook.echec_de_verification_du_webhook');
    return new Response('Vérification du webhook échouée.', { status: 403 });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Erreur de vérification';
    return new Response(errorMsg, { status: 500 });
  }
}

async function handlePost(request: NextRequest) {
  const rawBody = await request.text();
  if (!whatsappService.verifyWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))) {
    logger.warn('whats_app_webhook.signature_x_hub_signature_256');
    return NextResponse.json({ success: false, error: 'Signature invalide' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    // Corps illisible : rien à rejouer, Meta ne doit pas renvoyer
    logger.error('whats_app_webhook.corps_json_invalide');
    return NextResponse.json({ success: false, error: 'Corps JSON invalide' }, { status: 200 });
  }

  // Accusé immédiat ; le traitement (réponses, statuts) se fait après la réponse HTTP
  after(async () => {
    try {
      const summary = await whatsappService.processWebhookPayload(body);
      if (summary.duplicateMessages) {
        logger.info('whatsapp_webhook.duplicate_messages_ignored', { count: summary.duplicateMessages });
      }
    } catch (err: unknown) {
      logger.error('whats_app_webhook.erreur_lors_du_traitement', { error: err });
    }
  });

  return NextResponse.json({ success: true, received: true });
}

export const GET = withObservability('/api/webhooks/whatsapp', handleGet);
export const POST = withObservability('/api/webhooks/whatsapp', handlePost);
