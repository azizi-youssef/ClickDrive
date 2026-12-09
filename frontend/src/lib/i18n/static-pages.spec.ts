import { describe, expect, it } from 'vitest';
import { isStaticLocalePath } from './routing';

describe('isStaticLocalePath', () => {
  it('ne concerne que les pages migrées vers app/(site)/site-static/[lang]', () => {
    expect(isStaticLocalePath('/cgv')).toBe(true);
    expect(isStaticLocalePath('/faq')).toBe(true);
    expect(isStaticLocalePath('/about')).toBe(true);
    expect(isStaticLocalePath('/contact')).toBe(false);
    expect(isStaticLocalePath('/cgv/autre')).toBe(false);
    expect(isStaticLocalePath('/site-static/fr/cgv')).toBe(false);
  });
});
