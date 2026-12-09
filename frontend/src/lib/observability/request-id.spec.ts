import { describe, expect, it } from 'vitest';
import { resolveRequestId } from './request-id';

describe('resolveRequestId', () => {
  it('reprend un identifiant bien formé', () => {
    expect(resolveRequestId('req_ABC-12345.x')).toBe('req_ABC-12345.x');
    expect(resolveRequestId('7d0a8c6e-1b2f-4c3d-9e8f-123456789abc')).toBe('7d0a8c6e-1b2f-4c3d-9e8f-123456789abc');
  });

  it.each([null, undefined, '', 'court', 'a'.repeat(65), 'avec espace dans', 'ligne\nsuivante-12345', 'x'.repeat(10) + '\r\nSet-Cookie: a=b', '<script>alert(1)</script>'])(
    'refuse « %s » et en crée un nouveau (aucune injection dans les journaux)',
    (value) => {
      const id = resolveRequestId(value as string | null | undefined);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  );

  it('crée des identifiants distincts', () => {
    expect(resolveRequestId(null)).not.toBe(resolveRequestId(null));
  });
});
