// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImage, MAX_REQUEST_BYTES, planUploadBatches } from './image-compress';

const MB = 1024 * 1024;

describe('planUploadBatches — respect de la limite de 4,5 Mo de la plateforme', () => {
  it('regroupe les petits fichiers dans un seul envoi', () => {
    expect(planUploadBatches([MB, MB, MB])).toEqual({ batches: [[0, 1, 2]], tooLarge: [] });
  });

  it('coupe en plusieurs envois sans jamais dépasser la limite', () => {
    const sizes = [1.5 * MB, 1.5 * MB, 1.5 * MB, 1.5 * MB, 1.5 * MB];
    const { batches, tooLarge } = planUploadBatches(sizes);
    expect(tooLarge).toEqual([]);
    expect(batches).toEqual([[0, 1], [2, 3], [4]]);
    for (const batch of batches) {
      expect(batch.reduce((sum, index) => sum + sizes[index]!, 0)).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
    }
  });

  it('écarte un fichier trop lourd à lui seul sans bloquer les autres', () => {
    expect(planUploadBatches([MB, 6 * MB, MB])).toEqual({ batches: [[0, 2]], tooLarge: [1] });
  });

  it('accepte un fichier exactement à la limite et conserve l’ordre', () => {
    expect(planUploadBatches([MAX_REQUEST_BYTES, 1])).toEqual({ batches: [[0], [1]], tooLarge: [] });
  });

  it('ne produit aucun lot pour une liste vide', () => {
    expect(planUploadBatches([])).toEqual({ batches: [], tooLarge: [] });
  });
});

describe('compressImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renvoie le fichier d’origine pour autre chose qu’une image', async () => {
    const file = new File(['pdf'], 'a.pdf', { type: 'application/pdf' });
    expect(await compressImage(file)).toBe(file);
  });

  it('renvoie le fichier d’origine quand le navigateur ne sait pas décoder l’image', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('illisible')));
    const file = new File([new Uint8Array(10)], 'photo.jpg', { type: 'image/jpeg' });
    expect(await compressImage(file)).toBe(file);
  });

  it('produit un WebP redimensionné plus léger quand tout est disponible', async () => {
    const bitmap = { width: 4000, height: 3000, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob([new Uint8Array(500_000)], { type: 'image/webp' })),
    };
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : create(tag)
    );

    const original = new File([new Uint8Array(6 * MB)], 'IMG_0001.JPG', { type: 'image/jpeg' });
    const result = await compressImage(original, { maxEdge: 1920 });

    expect(result.type).toBe('image/webp');
    expect(result.name).toBe('IMG_0001.webp');
    expect(result.size).toBe(500_000);
    expect([canvas.width, canvas.height]).toEqual([1920, 1440]);
    expect(bitmap.close).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('garde l’original si l’encodage WebP n’est pas pris en charge', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 100, height: 100, close: vi.fn() }));
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['x'], { type: 'image/png' })),
    };
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : create(tag)
    );
    const original = new File([new Uint8Array(1000)], 'a.png', { type: 'image/png' });
    expect(await compressImage(original)).toBe(original);
    vi.restoreAllMocks();
  });
});
