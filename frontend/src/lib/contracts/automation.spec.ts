import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  createError: null as null | { code: string },
  ready: false,
}));

vi.mock('./service-shared', () => {
  class ContractServiceError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string
    ) {
      super(message);
    }
  }
  return { ContractServiceError };
});
vi.mock('./contracts.service', async () => {
  const { ContractServiceError } = await import('./service-shared');
  return {
    contractsService: {
      create: vi.fn(async () => {
        mocks.calls.push('create');
        if (mocks.createError) throw new ContractServiceError(409, mocks.createError.code, 'x');
        return { contractId: 'c1', reference: 'CTR-1', status: 'PENDING_CUSTOMER_INFO', created: true };
      }),
    },
  };
});
vi.mock('./generation.service', () => ({
  generationService: {
    evaluate: vi.fn(async () => {
      mocks.calls.push('evaluate');
      return { status: mocks.ready ? 'READY_FOR_GENERATION' : 'PENDING_CUSTOMER_INFO', ready: mocks.ready, missing: [], vehicleTypeMatches: true };
    }),
    generate: vi.fn(async () => {
      mocks.calls.push('generate');
    }),
  },
}));
vi.mock('./customer-info.service', () => ({
  customerInfoService: {
    requestFromCustomer: vi.fn(async () => {
      mocks.calls.push('request');
      return { sent: true };
    }),
  },
}));

import { logger } from '@/lib/observability/logger';
import { prepareContractAfterApproval } from './automation';

const input = { bookingId: 'b1', agencyId: 'a1', actorId: 'u1', appUrl: 'https://clickdrive.ma' };

beforeEach(() => {
  mocks.calls = [];
  mocks.createError = null;
  mocks.ready = false;
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

describe('prepareContractAfterApproval', () => {
  it('données incomplètes : contrat créé, vérifié, puis demande envoyée au client ; jamais de génération automatique', async () => {
    await prepareContractAfterApproval(input);
    expect(mocks.calls).toEqual(['create', 'evaluate', 'request']);
  });

  it('données complètes : contrat prêt, aucun e-mail, aucune génération automatique (l’agence relit et génère)', async () => {
    mocks.ready = true;
    await prepareContractAfterApproval(input);
    expect(mocks.calls).toEqual(['create', 'evaluate']);
  });

  it('agence sans modèle actif, modèles ambigus, droit manquant, réservation non éligible : silencieux, rien d’autre n’est tenté', async () => {
    for (const code of ['no_template', 'ambiguous_template', 'forbidden', 'booking_not_eligible']) {
      mocks.calls = [];
      mocks.createError = { code };
      await expect(prepareContractAfterApproval(input)).resolves.toBeUndefined();
      expect(mocks.calls).toEqual(['create']);
    }
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('erreur inattendue : jamais propagée (l’acceptation de la réservation n’est pas affectée), journalisée par code seulement', async () => {
    mocks.createError = { code: 'DB_FAILED' };
    await expect(prepareContractAfterApproval(input)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith('contracts.preparation_du_contrat_apres_acceptation', { error: 'DB_FAILED' });
  });
});
