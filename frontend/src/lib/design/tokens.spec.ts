import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveRange } from './tokens';

describe('resolveRange', () => {
  afterEach(() => vi.useRealTimers());

  it('utilise la date locale, même juste après minuit', () => {
    vi.useFakeTimers();
    // 00:30 heure locale : en UTC (fuseau en avance), toISOString() donnerait la veille
    vi.setSystemTime(new Date(2026, 11, 2, 0, 30));
    expect(resolveRange('today')).toEqual({ from: '2026-12-02', to: '2026-12-02' });
  });

  it.each([
    ['7d', 7],
    ['30d', 30],
    ['90d', 90],
  ] as const)('%s couvre exactement %i jours, à toute heure', (preset, days) => {
    vi.useFakeTimers();
    for (const hour of [0, 0, 12, 23]) {
      vi.setSystemTime(new Date(2026, 11, 2, hour, 30));
      const { from, to } = resolveRange(preset);
      const span = (Date.parse(String(to)) - Date.parse(String(from))) / 86_400_000 + 1;
      expect(Math.round(span)).toBe(days);
      expect(to).toBe('2026-12-02');
    }
  });

  it('« Tout » ne borne rien', () => {
    expect(resolveRange('all')).toEqual({});
  });
});
