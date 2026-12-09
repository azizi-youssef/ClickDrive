import { NextRequest, NextResponse } from 'next/server';
import { requireCronAuth } from '@/lib/api/cron-auth';
import { serverError } from '@/lib/api/server-error';
import { runContractReconciliation } from '@/lib/contracts/reconciliation.service';
import { withCronMonitoring } from '@/lib/observability/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Réconciliation du stockage des contrats avec la base (fichiers orphelins, fichiers manquants).
 * Appelée chaque jour par .github/workflows/contracts-reconcile.yml avec « Authorization: Bearer CRON_SECRET ».
 * Simulation seule tant que CONTRACTS_RECONCILE_ENABLED n'est pas « true » : rien n'est supprimé.
 */
async function handleGet(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  try {
    const apply = process.env.CONTRACTS_RECONCILE_ENABLED?.trim().toLowerCase() === 'true';
    const report = await runContractReconciliation({ apply });
    return NextResponse.json({ success: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return serverError(error, '/api/cron/contracts-reconcile');
  }
}

export const GET = withCronMonitoring('contracts-reconcile', handleGet);
