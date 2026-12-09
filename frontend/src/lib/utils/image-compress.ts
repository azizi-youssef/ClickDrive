/**
 * Préparation des images avant envoi (navigateur uniquement).
 *
 * Vercel refuse tout corps de requête de fonction supérieur à 4,5 Mo AVANT que le code serveur ne s'exécute
 * (réponse 413 non JSON). Une photo de téléphone dépasse souvent 4,5 Mo : elle est donc redimensionnée et
 * recompressée en WebP côté client, puis les fichiers sont répartis en lots qui tiennent dans la limite.
 * Le serveur revalide tout (signature réelle du fichier, taille) : cette étape n'est qu'un confort et une
 * protection contre la limite de la plateforme, jamais une garantie de sécurité.
 */

/** Taille maximale d'un envoi complet : 4,5 Mo de plateforme moins la marge des en-têtes multipart. */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

/** Taille visée pour une image compressée : laisse de la place pour d'autres champs dans le même envoi. */
export const TARGET_IMAGE_BYTES = 1.5 * 1024 * 1024;

type CompressOptions = { maxEdge?: number; targetBytes?: number };

const QUALITY_STEPS = [0.82, 0.7, 0.58, 0.45] as const;

function canCompress(): boolean {
  return typeof document !== 'undefined' && typeof createImageBitmap === 'function';
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
}

/**
 * Renvoie une version WebP redimensionnée de l'image, ou le fichier d'origine si la compression est impossible
 * (navigateur sans support, fichier illisible) ou ne réduit pas le poids.
 */
export async function compressImage(file: File, options: CompressOptions = {}): Promise<File> {
  const { maxEdge = 1920, targetBytes = TARGET_IMAGE_BYTES } = options;
  if (!canCompress() || !file.type.startsWith('image/')) return file;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }

  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    let best: Blob | null = null;
    for (const quality of QUALITY_STEPS) {
      const blob = await toBlob(canvas, quality);
      if (!blob || blob.type !== 'image/webp') return file; // encodage WebP non pris en charge
      best = blob;
      if (blob.size <= targetBytes) break;
    }
    if (!best || (best.size >= file.size && file.size <= MAX_REQUEST_BYTES)) return file;

    const name = file.name.replace(/\.[^./\\]+$/, '') || 'image';
    return new File([best], `${name}.webp`, { type: 'image/webp', lastModified: Date.now() });
  } finally {
    bitmap.close();
  }
}

/**
 * Répartit des fichiers (dans l'ordre) en lots dont la somme ne dépasse pas `limit`.
 * Un fichier qui dépasse seul la limite est renvoyé dans `tooLarge` (index d'origine) et exclu des lots.
 */
export function planUploadBatches(
  sizes: readonly number[],
  limit: number = MAX_REQUEST_BYTES
): { batches: number[][]; tooLarge: number[] } {
  const batches: number[][] = [];
  const tooLarge: number[] = [];
  let current: number[] = [];
  let currentBytes = 0;
  sizes.forEach((size, index) => {
    if (size > limit) {
      tooLarge.push(index);
      return;
    }
    if (current.length > 0 && currentBytes + size > limit) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(index);
    currentBytes += size;
  });
  if (current.length > 0) batches.push(current);
  return { batches, tooLarge };
}
