import { withObservability } from '@/lib/observability/api';
import { NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { subscriptionService } from '@/lib/services/subscription.service';

async function handleGet() {
  try {
    const plans = await subscriptionService.getSubscriptionPlans();
    return NextResponse.json({ success: true, data: plans });
  } catch (error: unknown) {
    return serverError(error, '/api/subscriptions/plans', 'Impossible de récupérer les forfaits.');
  }
}

export const GET = withObservability('/api/subscriptions/plans', handleGet);
