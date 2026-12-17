import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { withObservability } from '@/lib/observability/api';

/** Santé de l'application et de la base : réponse publique minimale (aucun détail interne), durée de la lecture en base mesurée */
async function handleGet() {
  const checks: Record<string, string> = {
    app: 'ok',
    supabase: 'configured',
    database: 'checking',
  };
  let databaseMs: number | null = null;

  try {
    const supabase = await createClient();
    if (supabase) {
      const started = performance.now();
      // Délai borné : une sonde de disponibilité ne doit jamais rester suspendue sur une base lente
      const { error } = await Promise.race([
        supabase.from('platform_settings').select('id').limit(1),
        new Promise<{ error: Error }>((resolve) => setTimeout(() => resolve({ error: new Error('timeout') }), 3000)),
      ]);
      databaseMs = Math.round(performance.now() - started);
      checks.database = error ? 'error' : 'ok';
    } else {
      checks.supabase = 'misconfigured';
      checks.database = 'skipped';
    }
  } catch {
    checks.database = 'error';
    checks.supabase = 'error';
  }

  const healthy = checks.database === 'ok';
  return NextResponse.json(
    { success: healthy, checks, databaseMs, timestamp: new Date().toISOString() },
    { status: healthy ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}

export const GET = withObservability('/api/health', handleGet);
