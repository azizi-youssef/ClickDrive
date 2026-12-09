import { supabaseRefFromUrl } from '../../scripts/staging-preflight.mjs';
import { percentile } from '../../scripts/measure-ttfb.mjs';
import { describe, expect, it } from 'vitest';

describe('staging-preflight', () => {
  it('extrait la rÃ©fÃ©rence de projet Supabase', () => {
    expect(supabaseRefFromUrl('https://abcdefghij.supabase.co')).toBe('abcdefghij');
    expect(supabaseRefFromUrl('https://abcdefghij.supabase.co/rest/v1')).toBe('abcdefghij');
    expect(supabaseRefFromUrl('http://localhost:54321')).toBeNull();
    expect(supabaseRefFromUrl('pas une url')).toBeNull();
  });
});

describe('measure-ttfb', () => {
  it('percentiles (mÃ©thode du rang le plus proche)', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile([7], 95)).toBe(7);
    expect(Number.isNaN(percentile([], 50))).toBe(true);
  });
});
