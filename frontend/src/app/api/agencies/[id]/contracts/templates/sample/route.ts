import { withObservability } from '@/lib/observability/api';
import { NextRequest, NextResponse } from 'next/server';
import { authorizeContractRequest, contractErrorResponse, isGuardResponse } from '@/lib/contracts/route-helpers';
import { buildSampleContractDocx, SAMPLE_TEMPLATE_FILE_NAME } from '@/lib/contracts/sample-template';
import { DOCX_MIME } from '@/lib/contracts/file-validation';

type RouteContext = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

/** Modèle Word d'exemple (toutes les variables du registre déjà placées) : contenu fixe, réservé aux membres de l'agence (contracts.read) */
async function handleGet(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await authorizeContractRequest(request, id, 'contracts.read', {
    mutating: false,
    rateKey: 'contracts-sample',
    limit: 30,
    windowMs: 60_000,
  });
  if (isGuardResponse(guard)) return guard;

  try {
    return new NextResponse(Buffer.from(buildSampleContractDocx()), {
      status: 200,
      headers: {
        'Content-Type': DOCX_MIME,
        'Content-Disposition': `attachment; filename="${SAMPLE_TEMPLATE_FILE_NAME}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return contractErrorResponse(error, '/api/agencies/[id]/contracts/templates/sample GET');
  }
}

export const GET = withObservability('/api/agencies/[id]/contracts/templates/sample', handleGet);
