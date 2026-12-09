import { apiOk } from '@/lib/api/response';
import { withObservability } from '@/lib/observability/api';
import { serverError } from '@/lib/api/server-error';
import { subscriptionService } from '@/lib/services/subscription.service';

async function handleGet() {
  try {
    const plans = await subscriptionService.getSubscriptionPlans();
    return apiOk(plans);
  } catch (error: unknown) {
    return serverError(error, '/api/subscriptions/plans', 'Impossible de récupérer les forfaits.');
  }
}

export const GET = withObservability('/api/subscriptions/plans', handleGet);
