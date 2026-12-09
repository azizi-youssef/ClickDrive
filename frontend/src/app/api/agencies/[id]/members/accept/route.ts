import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { getServerAuth } from '@/lib/auth/server';
import { createClient } from '@/lib/supabase/server';

type RouteContext = { params: Promise<{ id: string }> };

async function handlePost(_request: NextRequest, context: RouteContext) {
  const auth = await getServerAuth();
  if (!auth) {
    return NextResponse.json(
      { success: false, error: 'Authentification requise' },
      { status: 401 }
    );
  }

  const { id: agencyId } = await context.params;
  const supabase = await createClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: 'Service de données indisponible.' },
      { status: 503 }
    );
  }

  const { error } = await supabase.rpc('accept_agency_invitation', {
    p_agency_id: agencyId,
  });

  if (error) {
    if (error.code === 'P0002' || error.code === '42501') {
      return NextResponse.json(
        { success: false, error: 'Invitation invalide ou expirée.' },
        { status: 403 }
      );
    }
    logger.error('agency_members.invitation_acceptance_failed', { error });
    return NextResponse.json(
      { success: false, error: 'Impossible d\'accepter cette invitation.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true });
}

export const POST = withObservability('/api/agencies/[id]/members/accept', handlePost);
