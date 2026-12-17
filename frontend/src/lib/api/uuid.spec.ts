import { describe, expect, it } from 'vitest';
import { isUuid } from './uuid';

describe('isUuid', () => {
  it('accepte un UUID, refuse le reste', () => {
    expect(isUuid('10000000-0000-4000-8000-00000000000a')).toBe(true);
    for (const bad of ['', 'abc', "1'; DROP TABLE x;--", null, undefined, 42, '10000000-0000-4000-8000-00000000000a ']) {
      expect(isUuid(bad)).toBe(false);
    }
  });
});
