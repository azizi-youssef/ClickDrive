import { NextRequest, NextResponse } from 'next/server';
import { serverError } from '@/lib/api/server-error';
import { requirePlatformAdminApi } from '@/lib/auth/admin-api';
import { agenciesService } from '@/lib/services/agencies.service';
import { vehiclesService } from '@/lib/services/vehicles.service';
import { getPublicCatalog } from '@/lib/services/public-catalog.service';
import { toPublicAgencies } from '@/lib/agencies/public';
import { withObservability } from '@/lib/observability/api';

async function handleGet(req: NextRequest) {
  const onlyActive = req.nextUrl.searchParams.get('onlyActive') !== 'false';

  if (!onlyActive) {
    const denied = await requirePlatformAdminApi();
    if (denied) return denied;
  }

  try {
    // Liste publique (agences actives) : identique pour tout le monde, servie depuis le catalogue en cache ;
    // lecture directe en base seulement si le cache est illisible
    if (onlyActive) {
      const catalog = await getPublicCatalog();
      if (catalog) {
        return NextResponse.json(
          { success: true, data: catalog.agencies, meta: { total: catalog.agencies.length } },
          { headers: { 'Cache-Control': 'public, s-maxage=15' } }
        );
      }
    }

    const [agencies, vehicles] = await Promise.all([
      agenciesService.getAgencies(onlyActive),
      vehiclesService.getVehicles(),
    ]);
    const withCounts = agencies.map((agency) => ({
      ...agency,
      vehicle_count:
        agency.vehicle_count ??
        vehicles.filter((v) => v.agency_id === agency.id).length,
    }));

    return NextResponse.json({
      success: true,
      data: onlyActive ? toPublicAgencies(withCounts) : withCounts,
      meta: { total: withCounts.length },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error: unknown) {
    return serverError(error, '/api/agencies');
  }
}

export const GET = withObservability('/api/agencies', handleGet);
