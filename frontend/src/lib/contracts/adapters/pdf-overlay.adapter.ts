import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { overlayTargetSchema, type FieldMapping } from '../engine';
import { RenderError, type FillIssue } from './errors';
import { fitText, unsupportedCharacters } from './pdf-text';

/**
 * PdfOverlayAdapter : écrit les valeurs à des positions choisies par l'agence sur un PDF ordinaire (non interactif).
 *
 * Repère : (x, y) est le coin SUPÉRIEUR GAUCHE de la boîte, en points depuis le haut de la page (1 pt = 1/72 po ; A4 ≈ 595 × 842).
 * Chaque champ est vérifié AVANT dessin : boîte dans la page, caractères encodables, texte qui tient (selon la politique de
 * débordement). Un champ qui ne passe pas n'est pas dessiné et est rapporté ; l'appelant refuse alors la génération.
 * Une valeur vide laisse la zone intacte (rien n'est inventé).
 */

export type OverlayFillResult = { bytes: Uint8Array; issues: FillIssue[]; filled: number };

async function fillPdfOverlayInner(input: {
  pdfBytes: Uint8Array;
  mappings: readonly FieldMapping[];
  values: Readonly<Record<string, string>>;
}): Promise<OverlayFillResult> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(input.pdfBytes, { ignoreEncryption: false, updateMetadata: false });
  } catch {
    throw new RenderError('PDF_TEMPLATE_INVALID');
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = pdf.getPages();
  const issues: FillIssue[] = [];
  let filled = 0;

  for (const mapping of input.mappings) {
    const text = Object.hasOwn(input.values, mapping.fieldKey) ? input.values[mapping.fieldKey] : '';
    if (text === '') continue;
    const issue = (code: FillIssue['code'], message: string) => issues.push({ fieldKey: mapping.fieldKey, code, message });

    const parsed = overlayTargetSchema.safeParse(mapping.target ?? {});
    if (!parsed.success) {
      issue('OUT_OF_PAGE', 'Position du champ invalide.');
      continue;
    }
    const target = parsed.data;
    const page = pages[target.page - 1];
    if (!page) {
      issue('OUT_OF_PAGE', `La page ${target.page} n’existe pas dans le document.`);
      continue;
    }
    if (page.getRotation().angle % 360 !== 0) {
      issue('OUT_OF_PAGE', `La page ${target.page} est pivotée : le positionnement n’est pas pris en charge.`);
      continue;
    }
    const box = page.getMediaBox();
    if (target.x + target.width > box.width + 0.01 || target.y + target.height > box.height + 0.01) {
      issue('OUT_OF_PAGE', 'Le champ dépasse de la page.');
      continue;
    }
    if (target.rtl) {
      issue('UNSUPPORTED_CHARACTERS', 'Le sens de lecture droite à gauche n’est pas pris en charge pour un PDF positionné : utilisez un modèle Word.');
      continue;
    }
    const bad = unsupportedCharacters(text, font);
    if (bad.length > 0) {
      issue('UNSUPPORTED_CHARACTERS', `Caractères non pris en charge dans un PDF positionné : ${bad.slice(0, 5).join(' ')}. Utilisez un modèle Word.`);
      continue;
    }

    const fit = fitText(text, font, target);
    if (!fit) {
      issue('OVERFLOW', 'Le texte ne tient pas dans la zone prévue : agrandissez-la, réduisez la police ou autorisez la réduction automatique.');
      continue;
    }

    const top = box.y + box.height - target.y;
    fit.lines.forEach((line, index) => {
      const width = font.widthOfTextAtSize(line, fit.size);
      const offset = target.align === 'center' ? (target.width - width) / 2 : target.align === 'right' ? target.width - width : 0;
      page.drawText(line, {
        x: box.x + target.x + Math.max(0, offset),
        y: top - fit.size * 0.85 - index * fit.lineHeight,
        size: fit.size,
        font,
        color: rgb(0.05, 0.07, 0.12),
      });
    });
    filled += 1;
  }

  return { bytes: await pdf.save(), issues, filled };
}

/** Toute erreur imprévue du lecteur PDF (structure incohérente) devient une erreur neutre, jamais une erreur 500 détaillée */
export async function fillPdfOverlay(input: {
  pdfBytes: Uint8Array;
  mappings: readonly FieldMapping[];
  values: Readonly<Record<string, string>>;
}): Promise<OverlayFillResult> {
  try {
    return await fillPdfOverlayInner(input);
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('PDF_TEMPLATE_INVALID');
  }
}
