import type { PDFFont } from 'pdf-lib';

/**
 * Mesure et mise en page du texte inséré dans un PDF.
 *
 * Polices standard (Helvetica) : elles encodent le latin usuel (français, accents, œ, €) mais NI l'arabe NI les lettres latines
 * étendues rares. Un caractère non pris en charge n'est JAMAIS remplacé ni supprimé en silence : le champ est rapporté comme
 * non remplissable (UNSUPPORTED_CHARACTERS) et la génération échoue plutôt que d'imprimer un contrat tronqué. Pour l'arabe,
 * le modèle DOCX (mise en forme par le moteur de conversion) est la voie prise en charge.
 */

const supportedCache = new WeakMap<PDFFont, Set<number>>();

function supportedSet(font: PDFFont): Set<number> {
  let set = supportedCache.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    supportedCache.set(font, set);
  }
  return set;
}

/** Caractères du texte que la police ne sait pas écrire (sans les espaces et retours à la ligne, traités à part) */
export function unsupportedCharacters(text: string, font: PDFFont): string[] {
  const supported = supportedSet(font);
  const bad = new Set<string>();
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === '\n' || char === '\r' || char === '\t') continue;
    if (!supported.has(code)) bad.add(char);
  }
  return [...bad];
}

/** Retours à la ligne et tabulations ramenés à des espaces pour un champ d'une ligne ; plusieurs lignes : retours conservés */
function paragraphs(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n');
}

/** Découpe en lignes d'au plus `maxWidth` ; un mot plus long que la ligne est coupé par caractères (jamais de débordement) */
export function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of paragraphs(text)) {
    const words = paragraph.split(/ +/).filter((word) => word !== '');
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    const push = () => {
      lines.push(current);
      current = '';
    };
    for (let word of words) {
      // Mot trop long : on le découpe pour qu'il tienne sur une ligne
      while (font.widthOfTextAtSize(word, size) > maxWidth && word.length > 1) {
        let cut = word.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxWidth) cut -= 1;
        if (current) push();
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      const candidate = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
        push();
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) push();
  }
  return lines;
}

export type FitTarget = { width: number; height: number; fontSize: number; maxLines: number; overflow: 'shrink' | 'truncate' | 'error' };
export type FitResult = { lines: string[]; size: number; lineHeight: number; truncated: boolean };

export const LINE_HEIGHT_FACTOR = 1.2;
export const MIN_FONT_SIZE = 6;

/** Place le texte dans la boîte selon la politique de débordement ; `null` = ne tient pas (politique « error », ou même réduit) */
export function fitText(text: string, font: PDFFont, target: FitTarget): FitResult | null {
  const attempt = (size: number): FitResult | null => {
    const lines = wrapText(text, font, size, target.width);
    const lineHeight = size * LINE_HEIGHT_FACTOR;
    return lines.length <= target.maxLines && lines.length * lineHeight <= target.height + 0.01
      ? { lines, size, lineHeight, truncated: false }
      : null;
  };

  const natural = attempt(target.fontSize);
  if (natural) return natural;

  if (target.overflow === 'shrink') {
    for (let size = target.fontSize - 0.5; size >= MIN_FONT_SIZE; size -= 0.5) {
      const result = attempt(size);
      if (result) return result;
    }
    return null;
  }

  if (target.overflow === 'truncate') {
    const size = target.fontSize;
    const lineHeight = size * LINE_HEIGHT_FACTOR;
    const capacity = Math.max(1, Math.min(target.maxLines, Math.floor((target.height + 0.01) / lineHeight)));
    const lines = wrapText(text, font, size, target.width).slice(0, capacity);
    let last = lines[lines.length - 1] ?? '';
    // Ellipse en caractères ASCII : toujours encodable
    while (last.length > 0 && font.widthOfTextAtSize(`${last}...`, size) > target.width) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.trimEnd()}...`;
    return { lines, size, lineHeight, truncated: true };
  }
  return null;
}
