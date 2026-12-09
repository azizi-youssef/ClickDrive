import { describe, expect, it } from 'vitest';
import { hasSupabaseSessionCookie } from './middleware';

const request = (names: Record<string, string>) => ({
  cookies: { getAll: () => Object.entries(names).map(([name, value]) => ({ name, value })) },
});

describe('hasSupabaseSessionCookie', () => {
  it('visiteur anonyme : aucun cookie de session', () => {
    expect(hasSupabaseSessionCookie(request({}) as never)).toBe(false);
    expect(hasSupabaseSessionCookie(request({ 'cd-locale': 'fr' }) as never)).toBe(false);
  });
  it('reconnaît le cookie de session, même fragmenté', () => {
    expect(hasSupabaseSessionCookie(request({ 'sb-abc-auth-token': 'x' }) as never)).toBe(true);
    expect(hasSupabaseSessionCookie(request({ 'sb-abc-auth-token.0': 'x', 'sb-abc-auth-token.1': 'y' }) as never)).toBe(true);
  });
  it('ignore un cookie de session vide', () => {
    expect(hasSupabaseSessionCookie(request({ 'sb-abc-auth-token': '' }) as never)).toBe(false);
  });
});
