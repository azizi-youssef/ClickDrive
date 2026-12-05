// @vitest-environment jsdom
import '@/tests/setup/dom';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useResetOnChange } from './useResetOnChange';

function useForm(id: string) {
  const [text, setText] = useState('initial');
  const [runs, setRuns] = useState(0);
  useResetOnChange([id], () => {
    setText(`chargé ${id}`);
    setRuns((count) => count + 1);
  });
  return { text, setText, runs };
}

describe('useResetOnChange', () => {
  it('s’exécute au premier rendu puis seulement quand la dépendance change', () => {
    const { result, rerender } = renderHook(({ id }) => useForm(id), { initialProps: { id: 'a' } });
    expect(result.current.text).toBe('chargé a');
    expect(result.current.runs).toBe(1);

    act(() => result.current.setText('saisie'));
    rerender({ id: 'a' });
    expect(result.current.text).toBe('saisie');
    expect(result.current.runs).toBe(1);

    rerender({ id: 'b' });
    expect(result.current.text).toBe('chargé b');
    expect(result.current.runs).toBe(2);
  });
});
