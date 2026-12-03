import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { FillIssue } from './errors';
import { unsupportedCharacters, wrapText } from './pdf-text';

/**
 * Clauses configurées par l'agence, ajoutées en pages A4 à la fin d'un PDF (formats PDF : le document d'origine reste intact,
 * les clauses sont des pages SUPPLÉMENTAIRES intitulées « Conditions complémentaires »). Latin usuel seulement (voir pdf-text.ts) ;
 * un caractère non pris en charge fait échouer la génération au lieu d'être supprimé.
 */

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 56;
const BODY_SIZE = 10;
const TITLE_SIZE = 11;
const LINE = 14;

export type ClauseText = { title: string; content: string };

export async function appendClausePages(pdf: PDFDocument, clauses: readonly ClauseText[], heading = 'Conditions complémentaires'): Promise<{ added: number; issues: FillIssue[] }> {
  if (clauses.length === 0) return { added: 0, issues: [] };
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const issues: FillIssue[] = [];

  // Contrôle préalable : rien n'est dessiné si un caractère ne peut pas être écrit
  const printable = clauses.filter((clause) => {
    const bad = unsupportedCharacters(`${clause.title}\n${clause.content}`, regular);
    if (bad.length > 0) {
      issues.push({ fieldKey: `clause:${clause.title}`, code: 'UNSUPPORTED_CHARACTERS', message: `La clause « ${clause.title} » contient des caractères non pris en charge dans un PDF : ${bad.slice(0, 5).join(' ')}.` });
      return false;
    }
    return true;
  });
  if (printable.length === 0) return { added: 0, issues };

  const width = A4[0] - 2 * MARGIN;
  let page = pdf.addPage(A4);
  let added = 1;
  let y = A4[1] - MARGIN;
  const ink = rgb(0.05, 0.07, 0.12);

  const ensure = (needed: number) => {
    if (y - needed < MARGIN) {
      page = pdf.addPage(A4);
      added += 1;
      y = A4[1] - MARGIN;
    }
  };

  page.drawText(heading, { x: MARGIN, y: y - 14, size: 14, font: bold, color: ink });
  y -= 36;

  for (const clause of printable) {
    ensure(TITLE_SIZE + LINE * 2);
    page.drawText(clause.title, { x: MARGIN, y: y - TITLE_SIZE, size: TITLE_SIZE, font: bold, color: ink });
    y -= LINE + 4;
    for (const line of wrapText(clause.content, regular, BODY_SIZE, width)) {
      ensure(LINE);
      if (line !== '') page.drawText(line, { x: MARGIN, y: y - BODY_SIZE, size: BODY_SIZE, font: regular, color: ink });
      y -= LINE;
    }
    y -= 10;
  }
  return { added, issues };
}
