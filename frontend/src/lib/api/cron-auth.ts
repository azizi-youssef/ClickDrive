import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Garde commune des routes planifiées (GitHub Actions) : « Authorization: Bearer CRON_SECRET ».
 * Retourne la réponse de refus (503 sans CRON_SECRET configuré, 401 jeton absent ou faux), ou null si l'appel est autorisé.
 */
export function requireCronAuth(req: NextRequest): NextResponse | null {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ success: false, error: 'CRON_SECRET non configuré.' }, { status: 503 });
  }
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(req.headers.get('authorization') ?? '');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 401 });
  }
  return null;
}
