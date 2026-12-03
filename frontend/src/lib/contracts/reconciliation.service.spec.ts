import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  report: {} as Record<string, unknown>,
  rpcError: null as { message: string; code?: string } | null,
  removed: [] as string[][],
  removeError: false,
}));

vi.mock('@/lib/supabase/privileged', () => ({
  requireServiceRoleClient: async () => ({
    rpc: async () => ({ data: mocks.rpcError ? null : { ok: true, ...mocks.report }, error: mocks.rpcError }),
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          mocks.removed.push(paths);
          return { error: mocks.removeError ? { message: 'indisponible' } : null };
        },
      }),
    },
  }),
}));

import { runContractReconciliation } from './reconciliation.service';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const generated = (n: number, file = 'contract-1.pdf') => `generated/${uuid(1)}/${uuid(2)}/${uuid(n)}/${file}`;

beforeEach(() => {
  mocks.report = { unreferencedGenerated: [], unreferencedSigned: [], unreferencedTemplates: [], missingObjects: [] };
  mocks.rpcError = null;
  mocks.removed = [];
  mocks.removeError = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('runContractReconciliation', () => {
  it('simulation : les fichiers orphelins sont comptés mais rien n’est supprimé', async () => {
    mocks.report = { ...mocks.report, unreferencedGenerated: [generated(3), generated(4)] };
    const result = await runContractReconciliation({ apply: false });
    expect(result).toMatchObject({ applied: false, healthy: true, unreferencedGenerated: 2, deletedGenerated: 0 });
    expect(mocks.removed).toEqual([]);
  });

  it('application : seuls les fichiers « generated/…/contract-N.pdf|docx » bien formés sont supprimés, par lots', async () => {
    const good = Array.from({ length: 205 }, (_, index) => generated(index + 10));
    mocks.report = {
      ...mocks.report,
      unreferencedGenerated: [...good, `signed/${uuid(1)}/${uuid(2)}/${uuid(3)}/signed-contract.pdf`, `generated/${uuid(1)}/../autre/contract-1.pdf`, generated(5, 'contract-1.exe')],
    };
    const result = await runContractReconciliation({ apply: true });
    expect(result).toMatchObject({ applied: true, unreferencedGenerated: 205, deletedGenerated: 205 });
    expect(mocks.removed.map((batch) => batch.length)).toEqual([100, 100, 5]);
    expect(mocks.removed.flat().every((path) => path.startsWith('generated/'))).toBe(true);
  });

  it('les pièces signées et les modèles non référencés sont signalés, jamais supprimés', async () => {
    const signed = `signed/${uuid(1)}/${uuid(2)}/${uuid(3)}/signed-contract.pdf`;
    const template = `templates/${uuid(1)}/${uuid(4)}/${uuid(5)}/original`;
    mocks.report = { ...mocks.report, unreferencedSigned: [signed], unreferencedTemplates: [template] };
    const result = await runContractReconciliation({ apply: true });
    expect(result).toMatchObject({ unreferencedSigned: [signed], unreferencedTemplates: [template], deletedGenerated: 0 });
    expect(mocks.removed).toEqual([]);
  });

  it('un contrat dont le fichier a disparu rend le rapport « non sain », sans rien corriger', async () => {
    mocks.report = { ...mocks.report, missingObjects: [{ kind: 'signed', id: uuid(9), path: `signed/${uuid(1)}/x` }] };
    const result = await runContractReconciliation({ apply: true });
    expect(result.healthy).toBe(false);
    expect(result.missingObjects).toHaveLength(1);
  });

  it('suppression en échec : on s’arrête, le décompte ne compte que ce qui est réellement supprimé', async () => {
    mocks.report = { ...mocks.report, unreferencedGenerated: [generated(3)] };
    mocks.removeError = true;
    expect(await runContractReconciliation({ apply: true })).toMatchObject({ unreferencedGenerated: 1, deletedGenerated: 0 });
  });

  it('erreur de la base : propagée comme échec technique', async () => {
    mocks.rpcError = { message: 'boom', code: '57014' };
    await expect(runContractReconciliation({ apply: false })).rejects.toMatchObject({ code: 'DB_FAILED' });
  });
});
