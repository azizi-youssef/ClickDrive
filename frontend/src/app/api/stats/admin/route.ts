import { apiOk } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { statsService } from '@/lib/services/stats.service';

async function handleGet() {
  const gate = await requirePlatformPermissionApi('agencies.read');
  if (gate.denied) return gate.denied;

  try {
    const data = await statsService.getAdminStats();
    return apiOk(data);
  } catch (error: unknown) {
    return serverError(error, '/api/stats/admin');
  }
}

export const GET = withObservability('/api/stats/admin', handleGet);
