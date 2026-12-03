import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { RenderError } from './adapters/errors';
import { assertNoActivePdfContent } from './file-validation';

/**
 * ContractValidator : contrôle du PDF GÉNÉRÉ avant tout enregistrement. Un contrat qui ne passe pas ce contrôle n'est jamais
 * stocké ni proposé à l'impression : en-tête PDF, chargement complet, non chiffré, au moins une page, aucun contenu actif,
 * taille bornée. Renvoie l'empreinte SHA-256 et le nombre de pages enregistrés avec le contrat.
 */

export const MAX_GENERATED_BYTES = 25 * 1024 * 1024;
export const MAX_GENERATED_PAGES = 80;

export type GeneratedPdfInfo = { sha256: string; size: number; pageCount: number };

export async function validateGeneratedPdf(bytes: Uint8Array): Promise<GeneratedPdfInfo> {
  const invalid = () => new RenderError('RENDER_OUTPUT_INVALID');
  if (bytes.length === 0 || bytes.length > MAX_GENERATED_BYTES) throw invalid();
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw invalid();

  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, throwOnInvalidObject: true, updateMetadata: false });
    assertNoActivePdfContent(pdf);
  } catch {
    throw invalid();
  }
  if (pdf.context.trailerInfo.Encrypt) throw invalid();
  const pageCount = pdf.getPageCount();
  if (pageCount < 1 || pageCount > MAX_GENERATED_PAGES) throw invalid();

  return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, pageCount };
}
