import { apiFail, apiOk } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { invalidatePublicCatalog } from '@/lib/cache/public-catalog';
import { NextRequest } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformAdminApi } from '@/lib/auth/admin-api';
import { agenciesService } from '@/lib/services/agencies.service';
import type { AgencyStatus } from '@/types';

async function handlePatch(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requirePlatformAdminApi();
  if (denied) return denied;

  const { id } = await context.params;

  try {
    const body = await req.json();
    const status = body.status as AgencyStatus;
    const verified = Boolean(body.verified);

    if (!status) {
      return apiFail('Champ status requis', 400);
    }

    const updated = await agenciesService.updateAgencyStatus(id, status, verified);
    if (!updated) {
      return apiFail('Agence introuvable', 404);
    }

    invalidatePublicCatalog();
    return apiOk(updated);
  } catch (error: unknown) {
    return serverError(error, '/api/agencies/[id]/status');
  }
}

export const PATCH = withObservability('/api/agencies/[id]/status', handlePatch);
