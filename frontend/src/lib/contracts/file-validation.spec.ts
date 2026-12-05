import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  ContractFileError,
  DOCX_MIME,
  MAX_PDF_PAGES,
  MAX_TEMPLATE_BYTES,
  sanitizeFileName,
  validateContractFile,
  type ContractFileErrorCode,
} from './file-validation';

const CONTENT_TYPES =
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const DOCUMENT = (text: string) =>
  `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;

function docx(overrides: Record<string, string | Uint8Array> = {}, text = 'Locataire : {{customer.full_name}}'): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    'word/document.xml': strToU8(DOCUMENT(text)),
  };
  for (const [name, content] of Object.entries(overrides)) files[name] = typeof content === 'string' ? strToU8(content) : content;
  return zipSync(files);
}

async function pdfBytes(build?: (pdf: PDFDocument) => void | Promise<void>): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await build?.(pdf);
  return pdf.save();
}

async function codeOf(promise: Promise<unknown>): Promise<ContractFileErrorCode | 'OK'> {
  try {
    await promise;
    return 'OK';
  } catch (error) {
    if (error instanceof ContractFileError) return error.code;
    throw error;
  }
}

const check = (bytes: Uint8Array, fileName: string, declaredMime = '') => validateContractFile({ bytes, fileName, declaredMime });

describe('validateContractFile — noms et types', () => {
  it('nettoie le nom (chemin retiré) et refuse les noms vides ou piégés', () => {
    expect(sanitizeFileName('C:\\Users\\agence\\contrat.docx')).toBe('contrat.docx');
    expect(sanitizeFileName('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(sanitizeFileName('   ')).toBeNull();
    expect(sanitizeFileName('..')).toBeNull();
    expect(sanitizeFileName('a'.repeat(250) + '.pdf')).toBeNull();
  });

  it('refuse vide, trop gros, extension non prise en charge (doc, docm, exe, png, sans extension)', async () => {
    expect(await codeOf(check(new Uint8Array(0), 'a.pdf'))).toBe('FILE_EMPTY');
    expect(await codeOf(check(new Uint8Array(MAX_TEMPLATE_BYTES + 1), 'a.pdf'))).toBe('FILE_TOO_LARGE');
    for (const name of ['contrat.doc', 'contrat.docm', 'contrat.exe', 'image.png', 'contrat']) {
      expect(await codeOf(check(docx(), name)), name).toBe('UNSUPPORTED_TYPE');
    }
  });

  it('la signature binaire prime sur l’extension et le type déclaré', async () => {
    // Un exécutable ou du texte renommé en .pdf / .docx
    expect(await codeOf(check(strToU8('MZ\u0090\u0000 exécutable'), 'contrat.pdf', 'application/pdf'))).toBe('TYPE_MISMATCH');
    expect(await codeOf(check(strToU8('pas un zip'), 'contrat.docx', DOCX_MIME))).toBe('TYPE_MISMATCH');
    // Un DOCX renommé .pdf, un PDF renommé .docx
    expect(await codeOf(check(docx(), 'contrat.pdf'))).toBe('TYPE_MISMATCH');
    expect(await codeOf(check(await pdfBytes(), 'contrat.docx'))).toBe('TYPE_MISMATCH');
    // Type déclaré contradictoire
    expect(await codeOf(check(await pdfBytes(), 'contrat.pdf', 'image/png'))).toBe('TYPE_MISMATCH');
    // Type déclaré absent ou générique : accepté
    expect(await codeOf(check(await pdfBytes(), 'contrat.pdf', ''))).toBe('OK');
    expect(await codeOf(check(await pdfBytes(), 'contrat.pdf', 'application/octet-stream'))).toBe('OK');
  });
});

describe('validateContractFile — DOCX', () => {
  it('accepte un DOCX sain, calcule l’empreinte SHA-256 et repère les variables', async () => {
    const bytes = docx({}, 'Locataire {{customer.full_name}} — véhicule {{ vehicle.brand }} {{vehicle.model}} {{customer.full_name}}');
    const result = await check(bytes, 'Contrat Agence.docx', DOCX_MIME);
    expect(result).toMatchObject({ format: 'DOCX', fileName: 'Contrat Agence.docx', mimeType: DOCX_MIME, pageCount: null, size: bytes.length });
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.placeholders).toEqual(['customer.full_name', 'vehicle.brand', 'vehicle.model']);
    expect((await check(bytes, 'a.docx')).sha256).toBe(result.sha256);
  });

  it('refuse un document corrompu ou incomplet', async () => {
    const truncated = docx().slice(0, 200);
    expect(await codeOf(check(truncated, 'a.docx'))).toBe('DOCX_CORRUPT');
    const noDocument = zipSync({ '[Content_Types].xml': strToU8(CONTENT_TYPES), 'readme.txt': strToU8('x') });
    expect(await codeOf(check(noDocument, 'a.docx'))).toBe('DOCX_CORRUPT');
    // ZIP valide mais pas un document Word (type de contenu absent)
    const notWord = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(DOCUMENT('x')) });
    expect(await codeOf(check(notWord, 'a.docx'))).toBe('DOCX_CORRUPT');
  });

  it('refuse les macros et les objets intégrés (OLE, ActiveX)', async () => {
    expect(await codeOf(check(docx({ 'word/vbaProject.bin': new Uint8Array([1, 2, 3]) }), 'a.docx'))).toBe('DOCX_MACROS');
    expect(await codeOf(check(docx({ '[Content_Types].xml': CONTENT_TYPES.replace('document.main+xml', 'document.macroEnabled.main+xml') }), 'a.docx'))).toBe('DOCX_MACROS');
    expect(await codeOf(check(docx({ 'word/embeddings/oleObject1.bin': new Uint8Array([1]) }), 'a.docx'))).toBe('DOCX_EMBEDDED_OBJECTS');
    expect(await codeOf(check(docx({ 'word/activeX/activeX1.xml': '<x/>' }), 'a.docx'))).toBe('DOCX_EMBEDDED_OBJECTS');
  });

  it('refuse les relations externes dangereuses mais tolère les liens hypertexte', async () => {
    const rels = (type: string) =>
      `<Relationships xmlns="x"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="https://exemple.invalid/x" TargetMode="External"/></Relationships>`;
    expect(await codeOf(check(docx({ 'word/_rels/document.xml.rels': rels('attachedTemplate') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    expect(await codeOf(check(docx({ 'word/_rels/document.xml.rels': rels('oleObject') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    expect(await codeOf(check(docx({ 'word/_rels/document.xml.rels': rels('image') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    const withLink = await check(docx({ 'word/_rels/document.xml.rels': rels('hyperlink') }), 'a.docx');
    expect(withLink.warnings.map((w) => w.code)).toEqual(['EXTERNAL_HYPERLINKS']);
  });

  it('inspecte aussi les relations des réglages, en-têtes et pieds de page (modèle attaché distant, image distante)', async () => {
    const rels = (type: string) =>
      `<Relationships xmlns="x"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="https://exemple.invalid/x" TargetMode="External"/></Relationships>`;
    expect(await codeOf(check(docx({ 'word/_rels/settings.xml.rels': rels('attachedTemplate') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    expect(await codeOf(check(docx({ 'word/_rels/header1.xml.rels': rels('image') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    expect(await codeOf(check(docx({ 'word/_rels/footer2.xml.rels': rels('oleObject') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
    expect(await codeOf(check(docx({ '_rels/.rels': rels('attachedTemplate') }), 'a.docx'))).toBe('DOCX_EXTERNAL_RELATIONSHIP');
  });

  it('repère les variables des en-têtes et pieds de page, et y refuse les déclarations XML', async () => {
    const part = (tag: string, text: string) => `<w:${tag} xmlns:w="w"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${tag}>`;
    const result = await check(
      docx({ 'word/header1.xml': part('hdr', '{{agency.name}}'), 'word/footer1.xml': part('ftr', 'Page {{contract.number}}') }),
      'a.docx'
    );
    expect(result.placeholders).toEqual(['agency.name', 'contract.number', 'customer.full_name']);
    const dtd = '<!DOCTYPE hdr [<!ENTITY x "bomb">]>' + part('hdr', '&x;');
    expect(await codeOf(check(docx({ 'word/header1.xml': dtd }), 'a.docx'))).toBe('XML_DTD_FORBIDDEN');
  });

  it('refuse les déclarations XML (DTD, entités) : XXE et « billion laughs »', async () => {
    const dtd = '<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY x "bomb">]>' + DOCUMENT('&x;').replace('<?xml version="1.0"?>', '');
    expect(await codeOf(check(docx({ 'word/document.xml': dtd }), 'a.docx'))).toBe('XML_DTD_FORBIDDEN');
  });

  it('refuse les chemins piégés, les doublons et les bombes de décompression', async () => {
    expect(await codeOf(check(docx({ '../evil.txt': 'x' }), 'a.docx'))).toBe('DOCX_ZIP_UNSAFE');
    expect(await codeOf(check(docx({ '/abs.txt': 'x' }), 'a.docx'))).toBe('DOCX_ZIP_UNSAFE');
    expect(await codeOf(check(docx({ 'word\\evil.txt': 'x' }), 'a.docx'))).toBe('DOCX_ZIP_UNSAFE');
    // 48 Mo de zéros : quelques dizaines de Ko compressés
    const bomb = docx({ 'word/media/image1.bin': new Uint8Array(48 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(MAX_TEMPLATE_BYTES);
    expect(await codeOf(check(bomb, 'a.docx'))).toBe('DOCX_ZIP_UNSAFE');
  });
});

describe('validateContractFile — PDF', () => {
  it('PDF ordinaire : accepté pour le positionnement par surimpression, nombre de pages et A4', async () => {
    const result = await check(await pdfBytes(), 'contrat.pdf', 'application/pdf');
    expect(result).toMatchObject({ format: 'PDF_OVERLAY', pageCount: 1, acroFields: [], mimeType: 'application/pdf' });
    expect(result.warnings).toEqual([]);
  });

  it('PDF AcroForm : champs listés avec leur type', async () => {
    const bytes = await pdfBytes((pdf) => {
      const form = pdf.getForm();
      const name = form.createTextField('client.nom');
      name.addToPage(pdf.getPage(0), { x: 50, y: 700, width: 200, height: 20 });
      const box = form.createCheckBox('assurance');
      box.addToPage(pdf.getPage(0), { x: 50, y: 650, width: 14, height: 14 });
    });
    const result = await check(bytes, 'formulaire.pdf');
    expect(result.format).toBe('PDF_ACROFORM');
    expect(result.acroFields).toEqual([
      { name: 'client.nom', type: 'text' },
      { name: 'assurance', type: 'checkbox' },
    ]);
  });

  it('PDF corrompu, tronqué ou sans pages : refusé avec un message utile', async () => {
    expect(await codeOf(check(strToU8('%PDF-1.4\nce n’est pas un PDF valide'), 'a.pdf'))).toBe('PDF_CORRUPT');
    const valid = await pdfBytes();
    expect(await codeOf(check(valid.slice(0, Math.floor(valid.length / 2)), 'a.pdf'))).toBe('PDF_CORRUPT');
    const error = await check(strToU8('%PDF-1.4\nXX'), 'a.pdf').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractFileError);
    expect((error as ContractFileError).message).toMatch(/corrompu/);
  });

  it('PDF chiffré : refusé', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const encrypt = pdf.context.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFString.of('x'), U: PDFString.of('y'), P: -4 });
    pdf.context.trailerInfo.Encrypt = pdf.context.register(encrypt);
    expect(await codeOf(check(await pdf.save(), 'a.pdf'))).toBe('PDF_ENCRYPTED');
  });

  it('trop de pages : refusé', async () => {
    const pdf = await PDFDocument.create();
    for (let i = 0; i < MAX_PDF_PAGES + 1; i += 1) pdf.addPage();
    expect(await codeOf(check(await pdf.save(), 'a.pdf'))).toBe('PDF_TOO_MANY_PAGES');
  });

  it('contenu actif : JavaScript, lancement d’application, fichier joint — refusés', async () => {
    const withAction = (action: Record<string, unknown>) =>
      pdfBytes((pdf) => {
        const ref = pdf.context.register(pdf.context.obj({ Type: 'Action', ...action }));
        pdf.catalog.set(PDFName.of('OpenAction'), ref);
      });
    expect(await codeOf(check(await withAction({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }), 'a.pdf'))).toBe('PDF_ACTIVE_CONTENT');
    expect(await codeOf(check(await withAction({ S: 'Launch', F: PDFString.of('cmd.exe') }), 'a.pdf'))).toBe('PDF_ACTIVE_CONTENT');
    expect(await codeOf(check(await withAction({ S: 'SubmitForm', F: PDFString.of('https://exemple.invalid') }), 'a.pdf'))).toBe('PDF_ACTIVE_CONTENT');
    const attached = await pdfBytes(async (pdf) => {
      await pdf.attach(strToU8('secret'), 'fichier.txt', { mimeType: 'text/plain' });
    });
    expect(await codeOf(check(attached, 'a.pdf'))).toBe('PDF_ACTIVE_CONTENT');
  });

  it('PDF numérisé probable : accepté mais signalé (aucun OCR)', async () => {
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0)
    );
    const bytes = await pdfBytes(async (pdf) => {
      const image = await pdf.embedPng(png);
      pdf.getPage(0).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
    });
    const result = await check(bytes, 'scan.pdf');
    expect(result.format).toBe('PDF_OVERLAY');
    expect(result.warnings.map((w) => w.code)).toContain('LIKELY_SCANNED');
  });

  it('page hors A4 : accepté avec avertissement', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]);
    const result = await check(await pdf.save(), 'petit.pdf');
    expect(result.warnings.map((w) => w.code)).toContain('NOT_A4');
  });
});
