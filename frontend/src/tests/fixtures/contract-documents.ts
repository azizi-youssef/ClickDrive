import { strToU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

/** Documents de test des contrats (tests uniquement) : DOCX minimal, lecture du texte d'un DOCX et d'un PDF produits */

const CONTENT_TYPES =
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>';

export function buildDocx(bodyXml: string, extra: Record<string, string> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
    ),
  };
  for (const [name, content] of Object.entries(extra)) files[name] = strToU8(content);
  return zipSync(files);
}

export const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** Texte brut (balises retirées) d'une partie d'un DOCX */
export function docxPartText(bytes: Uint8Array, part = 'word/document.xml'): string {
  const files = unzipSync(bytes, { filter: (file) => file.name === part });
  return new TextDecoder().decode(files[part] ?? new Uint8Array()).replace(/<[^>]+>/g, '');
}

export function docxPartXml(bytes: Uint8Array, part = 'word/document.xml'): string {
  const files = unzipSync(bytes, { filter: (file) => file.name === part });
  return new TextDecoder().decode(files[part] ?? new Uint8Array());
}

/** Tout le contenu décodé des flux d'un PDF (contenus de page et apparences), en latin-1, pour y chercher du texte */
export async function pdfStreamsText(bytes: Uint8Array): Promise<string> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  let text = '';
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    try {
      if (object instanceof PDFRawStream) text += Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
      else if ('getContents' in object && typeof object.getContents === 'function') text += Buffer.from(object.getContents() as Uint8Array).toString('latin1');
    } catch {
      /* flux non décodable : ignoré */
    }
  }
  return text;
}

/** Vrai si le texte (ASCII / latin-1) est écrit dans les flux du PDF, en chaîne littérale ou hexadécimale */
export async function pdfContainsText(bytes: Uint8Array, text: string): Promise<boolean> {
  const streams = await pdfStreamsText(bytes);
  const hex = Buffer.from(text, 'latin1').toString('hex').toUpperCase();
  return streams.toUpperCase().includes(`<${hex}>`) || streams.includes(`(${text})`);
}
