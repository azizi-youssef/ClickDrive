import { withObservability } from '@/lib/observability/api';
import { NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformPermissionApi } from '@/lib/auth/access-api';
import { statsService } from '@/lib/services/stats.service';

async function handleGet() {
  const gate = await requirePlatformPermissionApi('agencies.read');
  if (gate.denied) return gate.denied;

  try {
    const data = await statsService.getAdminStats();
    return NextResponse.json({ success: true, data });
  } catch (error: unknown) {
    return serverError(error, '/api/stats/admin');
  }
}

export const GET = withObservability('/api/stats/admin', handleGet);
