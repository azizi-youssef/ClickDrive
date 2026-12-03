import { PDFDocument } from 'pdf-lib';
import { appendClausePages } from './adapters/clause-pages';
import { fillDocx } from './adapters/docx.adapter';
import { RenderError, type FillIssue } from './adapters/errors';
import { fillPdfAcroForm } from './adapters/pdf-acroform.adapter';
import { fillPdfOverlay } from './adapters/pdf-overlay.adapter';
import { convertDocxToPdf, type RendererConfig } from './adapters/pdf-renderer';
import { renderPlaceholders, type FieldMapping } from './engine';
import type { ContractFileFormat } from './file-validation';
import { validateGeneratedPdf, type GeneratedPdfInfo } from './generated-validation';

/**
 * ContractRenderer : transforme le document d'origine d'une version + les valeurs déjà résolues en document final.
 *
 *   DOCX          → variables remplies (DocxTemplateAdapter) → PDF par le service de conversion s'il est configuré,
 *                   sinon DOCX seul (`DOCX_ONLY`) : rien n'est faussement présenté comme un PDF
 *   PDF_ACROFORM  → champs remplis puis aplatis (PdfAcroFormAdapter) + pages de clauses
 *   PDF_OVERLAY   → texte positionné (PdfOverlayAdapter) + pages de clauses
 *
 * Tout PDF produit est contrôlé (ContractValidator : en-tête, intégrité, pages, aucun contenu actif) avant d'être rendu.
 * Les problèmes de remplissage (`issues`) sont rapportés, jamais corrigés en silence : l'appelant refuse la génération s'il y en a.
 */

export type RenderDocumentInput = {
  fileFormat: ContractFileFormat;
  originalBytes: Uint8Array;
  /** Correspondances déjà ajustées par la personnalisation (champs masqués retirés, obligations appliquées) */
  mappings: readonly FieldMapping[];
  values: Readonly<Record<string, string>>;
  sections?: Readonly<Record<string, boolean>>;
  /** Clauses activées, dans l'ordre ; les variables {{…}} de leur texte sont remplacées ici */
  clauses?: ReadonlyArray<{ title: string; content: string }>;
  renderer?: RendererConfig | null;
  fetchImpl?: typeof fetch;
};

export type RenderDocumentResult =
  | { kind: 'PDF'; bytes: Uint8Array; info: GeneratedPdfInfo; issues: FillIssue[]; unknownVariables: string[]; filled: number }
  | { kind: 'DOCX_ONLY'; docxBytes: Uint8Array; reason: 'RENDERER_NOT_CONFIGURED'; issues: FillIssue[]; unknownVariables: string[] };

function resolveClauses(
  clauses: RenderDocumentInput['clauses'],
  values: Readonly<Record<string, string>>
): { clauses: Array<{ title: string; content: string }>; unknown: string[] } {
  const unknown = new Set<string>();
  const resolved = (clauses ?? []).map((clause) => {
    const rendered = renderPlaceholders(clause.content, values);
    rendered.unknown.forEach((name) => unknown.add(name));
    return { title: clause.title, content: rendered.text };
  });
  return { clauses: resolved, unknown: [...unknown] };
}

export async function renderContractDocument(input: RenderDocumentInput): Promise<RenderDocumentResult> {
  const prepared = resolveClauses(input.clauses, input.values);

  if (input.fileFormat === 'DOCX') {
    const filled = fillDocx({
      originalBytes: input.originalBytes,
      values: input.values,
      sections: input.sections,
      clauses: prepared.clauses,
    });
    const unknownVariables = [...new Set([...filled.unknown, ...prepared.unknown])];
    if (!input.renderer) {
      return { kind: 'DOCX_ONLY', docxBytes: filled.bytes, reason: 'RENDERER_NOT_CONFIGURED', issues: [], unknownVariables };
    }
    const pdfBytes = await convertDocxToPdf(filled.bytes, input.renderer, input.fetchImpl);
    const info = await validateGeneratedPdf(pdfBytes);
    return { kind: 'PDF', bytes: pdfBytes, info, issues: [], unknownVariables, filled: Object.keys(input.values).length };
  }

  const fill =
    input.fileFormat === 'PDF_ACROFORM'
      ? await fillPdfAcroForm({ pdfBytes: input.originalBytes, mappings: input.mappings, values: input.values })
      : await fillPdfOverlay({ pdfBytes: input.originalBytes, mappings: input.mappings, values: input.values });

  let bytes = fill.bytes;
  const issues = [...fill.issues];
  if (prepared.clauses.length > 0) {
    let pdf: PDFDocument;
    try {
      pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch {
      throw new RenderError('RENDER_OUTPUT_INVALID');
    }
    const appended = await appendClausePages(pdf, prepared.clauses);
    issues.push(...appended.issues);
    bytes = await pdf.save();
  }

  const info = await validateGeneratedPdf(bytes);
  return { kind: 'PDF', bytes, info, issues, unknownVariables: prepared.unknown, filled: fill.filled };
}
