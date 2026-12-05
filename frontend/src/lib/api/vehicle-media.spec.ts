import { describe, expect, it } from 'vitest';
import { primaryImageUrl, sortVehicleImages } from './vehicle-media';

const images = [
  { url: 'c', is_primary: false, display_order: 2 },
  { url: 'a', is_primary: false, display_order: 1 },
  { url: 'p', is_primary: true, display_order: 9 },
];

describe('vehicle-media', () => {
  it('trie la principale d’abord puis par ordre, sans modifier le tableau d’origine', () => {
    expect(sortVehicleImages(images).map((image) => image.url)).toEqual(['p', 'a', 'c']);
    expect(images[0]!.url).toBe('c');
  });

  it('image principale, sinon la première, sinon null', () => {
    expect(primaryImageUrl(images)).toBe('p');
    expect(primaryImageUrl([{ url: 'x' }, { url: 'y' }])).toBe('x');
    expect(primaryImageUrl([])).toBeNull();
    expect(primaryImageUrl(null)).toBeNull();
  });
});
