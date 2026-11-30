// @vitest-environment jsdom
import '@/tests/setup/dom';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRealtimeRefresh } from './realtime';

function Probe({ onRefresh, jitter = 0, interval = 20_000 }: { onRefresh: () => void; jitter?: number; interval?: number }) {
  // Tableau littéral : nouvelle référence à chaque rendu, comme dans les pages
  const { lastRefreshAt } = useRealtimeRefresh({
    tables: ['vehicles', 'bookings'],
    onRefresh,
    pollingIntervalMs: interval,
    pollingJitter: jitter,
    realtime: false,
  });
  return <span data-testid="last">{lastRefreshAt ? 'ok' : 'none'}</span>;
}

describe('useRealtimeRefresh — sondage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('intervalle fixe par défaut : un rafraîchissement par période, même après plusieurs rendus', async () => {
    const onRefresh = vi.fn();
    render(<Probe onRefresh={onRefresh} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000 + 400);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // Le rafraîchissement a provoqué un rendu (setLastRefreshAt) : le minuteur ne repart pas de zéro
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('avec étalement : chaque sondage reste dans ±20 % de l’intervalle', async () => {
    const onRefresh = vi.fn();
    // 1er délai : 1 + (0 * 2 - 1) * 0,2 = 0,8 → 32 s ; 2e délai : ≈ 1,2 → 48 s
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.9999);
    render(<Probe onRefresh={onRefresh} jitter={0.2} interval={40_000} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_400); // 33,4 s : sondage de 32 s + anti-rebond de 350 ms
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_600); // 79 s : le 2e sondage n'est prévu qu'à 32 + 48 = 80 s
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500); // 80,5 s
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('onglet masqué : aucun sondage', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const onRefresh = vi.fn();
    render(<Probe onRefresh={onRefresh} jitter={0.2} interval={10_000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('démontage : le minuteur est arrêté', async () => {
    const onRefresh = vi.fn();
    const { unmount } = render(<Probe onRefresh={onRefresh} jitter={0.2} interval={10_000} />);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
