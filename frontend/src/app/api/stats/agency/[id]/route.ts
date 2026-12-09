import { apiOk } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { serverError } from '@/lib/api/server-error';
import { requireAgencyPermissionApi } from '@/lib/auth/access-api';
import { statsService } from '@/lib/services/stats.service';

async function handleGet(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const gate = await requireAgencyPermissionApi(id, 'reports.read');
  if (gate.denied) return gate.denied;

  try {
    const data = await statsService.getAgencyStats(id);
    return apiOk(data);
  } catch (error: unknown) {
    return serverError(error, '/api/stats/agency/[id]');
  }
}

export const GET = withObservability('/api/stats/agency/[id]', handleGet);
