import { PDFDocument, PDFDropdown, PDFOptionList, PDFTextField, StandardFonts } from 'pdf-lib';
import { acroTargetSchema, type FieldMapping } from '../engine';
import { RenderError, type FillIssue } from './errors';
import { MIN_FONT_SIZE, unsupportedCharacters } from './pdf-text';

/**
 * PdfAcroFormAdapter : remplit les champs d'un formulaire PDF (AcroForm) puis l'APLATIT : le contrat imprimé n'est plus
 * modifiable et son apparence est identique partout.
 *
 * Pris en charge : champs texte, listes déroulantes et listes d'options (la valeur doit exister parmi les choix : jamais de
 * choix approximatif). Cases à cocher, boutons radio, boutons et signatures NE sont PAS remplis (rapportés).
 * Une valeur vide laisse le champ vide ; un texte trop long pour son champ est réduit jusqu'à 6 pt, sinon rapporté comme débordement.
 */

export type AcroFillResult = { bytes: Uint8Array; issues: FillIssue[]; filled: number };

async function fillPdfAcroFormInner(input: {
  pdfBytes: Uint8Array;
  mappings: readonly FieldMapping[];
  values: Readonly<Record<string, string>>;
}): Promise<AcroFillResult> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(input.pdfBytes, { ignoreEncryption: false, updateMetadata: false });
  } catch {
    throw new RenderError('PDF_TEMPLATE_INVALID');
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.getForm();
  const issues: FillIssue[] = [];
  let filled = 0;

  for (const mapping of input.mappings) {
    const text = Object.hasOwn(input.values, mapping.fieldKey) ? input.values[mapping.fieldKey] : '';
    if (text === '') continue;
    const issue = (code: FillIssue['code'], message: string) => issues.push({ fieldKey: mapping.fieldKey, code, message });

    const target = acroTargetSchema.safeParse(mapping.target ?? {});
    if (!target.success) {
      issue('FIELD_NOT_FOUND', 'Champ du formulaire non précisé.');
      continue;
    }
    const field = form.getFieldMaybe(target.data.fieldName);
    if (!field) {
      issue('FIELD_NOT_FOUND', `Le champ « ${target.data.fieldName} » n’existe pas dans le formulaire PDF.`);
      continue;
    }

    const bad = unsupportedCharacters(text, font);
    if (bad.length > 0) {
      issue('UNSUPPORTED_CHARACTERS', `Caractères non pris en charge dans un formulaire PDF : ${bad.slice(0, 5).join(' ')}. Utilisez un modèle Word.`);
      continue;
    }

    if (field instanceof PDFTextField) {
      const max = field.getMaxLength();
      if (max !== undefined && text.length > max) {
        issue('OVERFLOW', `Le texte dépasse la longueur maximale du champ (${max} caractères).`);
        continue;
      }
      if (!field.isMultiline()) {
        const widget = field.acroField.getWidgets()[0];
        const available = widget ? widget.getRectangle().width - 4 : Number.POSITIVE_INFINITY;
        if (font.widthOfTextAtSize(text, MIN_FONT_SIZE) > available) {
          issue('OVERFLOW', 'Le texte ne tient pas dans le champ, même avec la plus petite police.');
          continue;
        }
        // Texte plus large que le champ à 10 pt : taille automatique (réduction) plutôt que rognage
        if (font.widthOfTextAtSize(text, 10) > available) field.setFontSize(0);
      }
      field.setText(text);
      filled += 1;
    } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
      if (!field.getOptions().includes(text)) {
        issue('OPTION_NOT_FOUND', `La valeur n’existe pas parmi les choix du champ « ${target.data.fieldName} ».`);
        continue;
      }
      field.select(text);
      filled += 1;
    } else {
      issue('FIELD_TYPE_UNSUPPORTED', `Le champ « ${target.data.fieldName} » (case, bouton ou signature) ne peut pas être rempli automatiquement.`);
    }
  }

  try {
    form.updateFieldAppearances(font);
    form.flatten();
    return { bytes: await pdf.save(), issues, filled };
  } catch {
    throw new RenderError('PDF_TEMPLATE_INVALID');
  }
}

/** Toute erreur imprévue du lecteur PDF (structure incohérente) devient une erreur neutre, jamais une erreur 500 détaillée */
export async function fillPdfAcroForm(input: {
  pdfBytes: Uint8Array;
  mappings: readonly FieldMapping[];
  values: Readonly<Record<string, string>>;
}): Promise<AcroFillResult> {
  try {
    return await fillPdfAcroFormInner(input);
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('PDF_TEMPLATE_INVALID');
  }
}
