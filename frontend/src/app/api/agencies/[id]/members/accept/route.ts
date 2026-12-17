import { apiFail } from '@/lib/api/response';
import { logger } from '@/lib/observability/logger';
import { isUuid } from '@/lib/api/uuid';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { getServerAuth } from '@/lib/auth/server';
import { createClient } from '@/lib/supabase/server';

type RouteContext = { params: Promise<{ id: string }> };

async function handlePost(_request: NextRequest, context: RouteContext) {
  const auth = await getServerAuth();
  if (!auth) {
    return apiFail('Authentification requise', 401);
  }

  const { id: agencyId } = await context.params;
  if (!isUuid(agencyId)) {
    return apiFail('Invitation invalide ou expirée.', 403);
  }
  const supabase = await createClient();
  if (!supabase) {
    return apiFail('Service de données indisponible.', 503);
  }

  const { error } = await supabase.rpc('accept_agency_invitation', {
    p_agency_id: agencyId,
  });

  if (error) {
    if (error.code === 'P0002' || error.code === '42501') {
      return apiFail('Invitation invalide ou expirée.', 403);
    }
    logger.error('agency_members.invitation_acceptance_failed', { error });
    return apiFail('Impossible d\'accepter cette invitation.', 500);
  }

  return NextResponse.json({ success: true });
}

export const POST = withObservability('/api/agencies/[id]/members/accept', handlePost);
