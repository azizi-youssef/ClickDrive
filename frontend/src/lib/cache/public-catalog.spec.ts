import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({ revalidateTag: (...args: unknown[]) => revalidateTag(...args) }));

import { invalidatePublicCatalog, PUBLIC_CATALOG_TAG } from './public-catalog';

beforeEach(() => revalidateTag.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('invalidatePublicCatalog', () => {
  it('vide immédiatement l’étiquette du catalogue public (aucune donnée périmée servie)', () => {
    invalidatePublicCatalog();
    expect(revalidateTag).toHaveBeenCalledExactlyOnceWith(PUBLIC_CATALOG_TAG, { expire: 0 });
  });

  it('ne fait jamais échouer l’écriture déjà faite si l’invalidation lève une erreur', () => {
    revalidateTag.mockImplementationOnce(() => {
      throw new Error('hors requête');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => invalidatePublicCatalog()).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });
});
