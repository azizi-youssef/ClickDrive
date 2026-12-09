import { apiFail, apiOk } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { NextRequest } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { statsService } from '@/lib/services/stats.service';

type RouteContext = { params: Promise<{ id: string }> };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

async function handleGet(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const gate = await requireAgencyPermissionApi(id, 'reports.read');
  if (gate.denied) return gate.denied;

  const params = _request.nextUrl.searchParams;
  const from = params.get('from');
  const to = params.get('to');

  if (from !== null && !DATE_PATTERN.test(from)) {
    return apiFail('Date de début invalide.', 400);
  }
  if (to !== null && !DATE_PATTERN.test(to)) {
    return apiFail('Date de fin invalide.', 400);
  }
  if (from && to && from > to) {
    return apiFail('La période est invalide.', 400);
  }

  const range = { from: from ?? undefined, to: to ?? undefined };

  try {
    const [stats, agenda] = await Promise.all([
      statsService.getAgencyDashboardStats(id, range),
      statsService.getAgencyAgenda(id),
    ]);
    return apiOk({ stats, agenda });
  } catch (error: unknown) {
    return serverError(error, '/api/stats/agency/[id]/dashboard');
  }
}

export const GET = withObservability('/api/stats/agency/[id]/dashboard', handleGet);
