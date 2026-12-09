import { logger } from '@/lib/observability/logger';
import { withObservability } from '@/lib/observability/api';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

async function handlePost() {
  try {
    const supabase = await createClient();
    if (!supabase) {
      return NextResponse.json(
        { success: false, error: 'Service de session indisponible.' },
        { status: 503 }
      );
    }
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    logger.error('auth.server_sign_out_failed', { error });
    return NextResponse.json(
      { success: false, error: 'La fermeture de session a échoué.' },
      { status: 500 }
    );
  }
}

export const POST = withObservability('/api/auth/logout', handlePost);
