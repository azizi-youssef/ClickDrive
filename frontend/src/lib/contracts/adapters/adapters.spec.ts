import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { buildDocx, docxPartText, docxPartXml, paragraph, pdfContainsText, pdfStreamsText } from '@/tests/fixtures/contract-documents';
import type { FieldMapping } from '../engine';
import { appendClausePages } from './clause-pages';
import { fillDocx } from './docx.adapter';
import { RenderError } from './errors';
import { fillPdfAcroForm } from './pdf-acroform.adapter';
import { fillPdfOverlay } from './pdf-overlay.adapter';

const values = { 'customer.full_name': 'Karim Benali', 'booking.reference': 'CD-2028-000123', 'agency.name': 'Agence Nador' };

describe('DocxTemplateAdapter', () => {
  it('remplace les variables du corps, d’un en-tête et d’une variable coupée en plusieurs blocs, sans toucher au reste', () => {
    const original = buildDocx(
      paragraph('Locataire : {{customer.full_name}} — réf. {{ booking.reference }}') +
        '<w:p><w:r><w:t>{{customer.</w:t></w:r><w:r><w:t>full_name}} (bis)</w:t></w:r></w:p>' +
        paragraph('Article 1 : le locataire s’engage à restituer le véhicule.'),
      { 'word/header1.xml': `<w:hdr xmlns:w="x"><w:p><w:r><w:t>{{agency.name}}</w:t></w:r></w:p></w:hdr>` }
    );
    const copy = original.slice();
    const result = fillDocx({ originalBytes: original, values });

    const text = docxPartText(result.bytes);
    expect(text).toContain('Locataire : Karim Benali — réf. CD-2028-000123');
    expect(text).toContain('Karim Benali (bis)');
    expect(text).toContain('Article 1 : le locataire s’engage à restituer le véhicule.');
    expect(text).not.toContain('{{');
    expect(docxPartText(result.bytes, 'word/header1.xml')).toBe('Agence Nador');
    expect(result.unknown).toEqual([]);
    // Le document d'origine n'est jamais modifié
    expect(original).toEqual(copy);
  });

  it('échappe le XML : une valeur ne peut pas injecter de balises', () => {
    const result = fillDocx({
      originalBytes: buildDocx(paragraph('{{customer.full_name}}')),
      values: { 'customer.full_name': '</w:t></w:r><w:r><w:t>INJECTÉ & <b>gras</b>' },
    });
    const xml = docxPartXml(result.bytes);
    expect(xml).toContain('&lt;/w:t&gt;');
    expect(xml).toContain('&amp;');
    expect(xml).not.toContain('<b>gras</b>');
  });

  it('variable inconnue ou prototype : rendue vide et rapportée, aucune donnée interne ne fuit', () => {
    const result = fillDocx({
      originalBytes: buildDocx(paragraph('[{{constructor}}][{{__proto__}}][{{toString}}][{{inconnue}}][{{customer.full_name}}]')),
      values,
    });
    expect(docxPartText(result.bytes)).toBe('[][][][][Karim Benali]');
    expect(result.unknown.sort()).toEqual(['__proto__', 'constructor', 'inconnue', 'toString']);
  });

  it('sections facultatives : affichées ou retirées, texte voisin intact', () => {
    const original = buildDocx(
      paragraph('Avant') + paragraph('{{#assurance_complementaire}}') + paragraph('Assurance complémentaire souscrite') + paragraph('{{/assurance_complementaire}}') + paragraph('Après')
    );
    const shown = docxPartText(fillDocx({ originalBytes: original, values, sections: { assurance_complementaire: true } }).bytes);
    const hidden = docxPartText(fillDocx({ originalBytes: original, values, sections: { assurance_complementaire: false } }).bytes);
    expect(shown).toContain('Assurance complémentaire souscrite');
    expect(hidden).not.toContain('Assurance complémentaire');
    expect(hidden).toContain('Avant');
    expect(hidden).toContain('Après');
  });

  it('liste de clauses : titre et contenu de chaque clause activée', () => {
    const original = buildDocx(
      paragraph('{{#clauses}}') + paragraph('{{title}}') + paragraph('{{content}}') + paragraph('{{/clauses}}') + paragraph('Fait à Nador')
    );
    const text = docxPartText(
      fillDocx({
        originalBytes: original,
        values,
        clauses: [
          { title: 'Carburant', content: 'Niveau identique au départ.' },
          { title: 'Dépôt', content: 'Caution restituée sous 7 jours.' },
        ],
      }).bytes
    );
    expect(text.indexOf('Carburant')).toBeLessThan(text.indexOf('Niveau identique au départ.'));
    expect(text.indexOf('Niveau identique')).toBeLessThan(text.indexOf('Dépôt'));
    expect(text).toContain('Caution restituée sous 7 jours.');
    expect(text).toContain('Fait à Nador');
  });

  it('retours à la ligne conservés (mentions légales sur plusieurs lignes)', () => {
    const xml = docxPartXml(fillDocx({ originalBytes: buildDocx(paragraph('{{agency.legal_information}}')), values: { 'agency.legal_information': 'RC 123\nICE 456' } }).bytes);
    expect(xml).toContain('<w:br/>');
  });

  it('texte arabe : conservé tel quel (la mise en forme est faite par le moteur de conversion)', () => {
    const result = fillDocx({ originalBytes: buildDocx(paragraph('{{customer.full_name}}')), values: { 'customer.full_name': 'محمد العلوي' } });
    expect(docxPartText(result.bytes)).toBe('محمد العلوي');
  });

  it('variable mal formée : erreur au message neutre, sans extrait du document', () => {
    const original = buildDocx(paragraph('Contrat confidentiel {{customer.full_name'));
    let error: unknown;
    try {
      fillDocx({ originalBytes: original, values });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('DOCX_TEMPLATE_INVALID');
    expect((error as RenderError).message).not.toMatch(/confidentiel/);
  });
});

async function blankPdf(build?: (pdf: PDFDocument) => void) {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  build?.(pdf);
  return pdf.save();
}

const overlay = (fieldKey: string, target: Record<string, unknown>): FieldMapping => ({
  fieldKey,
  sourcePath: 'customer.full_name',
  mappingType: 'OVERLAY',
  required: false,
  target: { page: 1, x: 72, y: 100, width: 200, height: 16, ...target },
});

describe('PdfOverlayAdapter', () => {
  it('écrit le texte à la position choisie, une valeur vide laisse la zone intacte', async () => {
    const result = await fillPdfOverlay({
      pdfBytes: await blankPdf(),
      mappings: [overlay('nom', {}), overlay('vide', { y: 300 })],
      values: { nom: 'Karim Benali', vide: '' },
    });
    expect(result.issues).toEqual([]);
    expect(result.filled).toBe(1);
    expect(await pdfContainsText(result.bytes, 'Karim Benali')).toBe(true);
  });

  it('accents français et symboles courants : encodés ; arabe : refusé, jamais remplacé par des « ? »', async () => {
    const ok = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('a', { width: 300 })], values: { a: 'Hélène Dupré — 280 € œuvre' } });
    expect(ok.issues).toEqual([]);

    const arabic = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('a', {})], values: { a: 'محمد العلوي' } });
    expect(arabic.filled).toBe(0);
    expect(arabic.issues).toEqual([expect.objectContaining({ fieldKey: 'a', code: 'UNSUPPORTED_CHARACTERS' })]);
    expect(arabic.issues[0].message).toMatch(/Word/);
  });

  it('débordement : « error » refuse, « shrink » réduit, « truncate » coupe avec des points', async () => {
    const long = 'Mohammed Abdelkrim El Mansouri Benhamou Ould Cheikh';
    const narrow = { width: 90 };
    const strict = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('n', { ...narrow, overflow: 'error' })], values: { n: long } });
    expect(strict.filled).toBe(0);
    expect(strict.issues[0]).toMatchObject({ code: 'OVERFLOW' });

    const shrunk = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('n', { width: 160, overflow: 'shrink', fontSize: 12 })], values: { n: long } });
    expect(shrunk.issues).toEqual([]);
    expect(await pdfContainsText(shrunk.bytes, long)).toBe(true);

    const cut = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('n', { ...narrow, overflow: 'truncate' })], values: { n: long } });
    expect(cut.issues).toEqual([]);
    expect(await pdfContainsText(cut.bytes, long)).toBe(false);
    expect(await pdfStreamsText(cut.bytes)).toContain('2E2E2E');
  });

  it('adresse longue sur plusieurs lignes ; mot sans espace plus long que la zone coupé sans débordement', async () => {
    const address = '12 rue des Orangers, résidence Al Andalous, appartement 5, quartier Hay Nahda, Casablanca';
    const multi = await fillPdfOverlay({
      pdfBytes: await blankPdf(),
      mappings: [overlay('a', { width: 180, height: 60, maxLines: 4 })],
      values: { a: address },
    });
    expect(multi.issues).toEqual([]);
    expect(multi.filled).toBe(1);

    const tooMany = await fillPdfOverlay({ pdfBytes: await blankPdf(), mappings: [overlay('a', { width: 180, height: 16, maxLines: 1 })], values: { a: address } });
    expect(tooMany.issues[0]).toMatchObject({ code: 'OVERFLOW' });

    const unbroken = await fillPdfOverlay({
      pdfBytes: await blankPdf(),
      mappings: [overlay('a', { width: 60, height: 60, maxLines: 4 })],
      values: { a: 'Abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    expect(unbroken.issues).toEqual([]);
  });

  it('page absente, boîte hors de la page, page pivotée, sens droite-à-gauche : rapportés sans rien dessiner', async () => {
    const rotated = await blankPdf((pdf) => pdf.getPage(0).setRotation(degrees(90)));
    const cases: Array<[Uint8Array, FieldMapping]> = [
      [await blankPdf(), overlay('p', { page: 3 })],
      [await blankPdf(), overlay('h', { x: 500, width: 200 })],
      [await blankPdf(), overlay('b', { y: 840, height: 20 })],
      [rotated, overlay('r', {})],
      [await blankPdf(), overlay('d', { rtl: true })],
    ];
    for (const [pdfBytes, mapping] of cases) {
      const result = await fillPdfOverlay({ pdfBytes, mappings: [mapping], values: { [mapping.fieldKey]: 'Karim' } });
      expect(result.filled, mapping.fieldKey).toBe(0);
      expect(result.issues, mapping.fieldKey).toHaveLength(1);
    }
  });

  it('plusieurs pages : chaque champ sur sa page', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const result = await fillPdfOverlay({
      pdfBytes: await pdf.save(),
      mappings: [overlay('p1', { page: 1 }), overlay('p2', { page: 2 })],
      values: { p1: 'PremierePage', p2: 'DeuxiemePage' },
    });
    expect(result.filled).toBe(2);
    expect(await pdfContainsText(result.bytes, 'DeuxiemePage')).toBe(true);
  });

  it('PDF illisible : erreur neutre', async () => {
    await expect(fillPdfOverlay({ pdfBytes: new TextEncoder().encode('%PDF-1.4 cassé'), mappings: [], values: {} })).rejects.toMatchObject({ code: 'PDF_TEMPLATE_INVALID' });
  });
});

const acro = (fieldKey: string, fieldName: string): FieldMapping => ({
  fieldKey,
  sourcePath: 'customer.full_name',
  mappingType: 'ACROFORM_FIELD',
  required: false,
  target: { fieldName },
});

async function formPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const form = pdf.getForm();
  form.createTextField('Nom').addToPage(page, { x: 50, y: 700, width: 200, height: 20 });
  form.createTextField('Court').addToPage(page, { x: 50, y: 660, width: 40, height: 20 });
  const limited = form.createTextField('Limite');
  limited.setMaxLength(5);
  limited.addToPage(page, { x: 50, y: 620, width: 100, height: 20 });
  const dropdown = form.createDropdown('Pays');
  dropdown.addOptions(['Maroc', 'France']);
  dropdown.addToPage(page, { x: 50, y: 580, width: 100, height: 20 });
  form.createCheckBox('Assurance').addToPage(page, { x: 50, y: 540, width: 14, height: 14 });
  return pdf.save();
}

describe('PdfAcroFormAdapter', () => {
  it('remplit texte et liste déroulante puis aplatit : plus aucun champ modifiable, texte visible', async () => {
    const result = await fillPdfAcroForm({
      pdfBytes: await formPdf(),
      mappings: [acro('nom', 'Nom'), acro('pays', 'Pays')],
      values: { nom: 'Karim Benali', pays: 'Maroc' },
    });
    expect(result.issues).toEqual([]);
    expect(result.filled).toBe(2);
    const filled = await PDFDocument.load(result.bytes);
    expect(filled.getForm().getFields()).toHaveLength(0);
    expect(await pdfContainsText(result.bytes, 'Karim Benali')).toBe(true);
  });

  it('champ absent, choix inexistant, type non pris en charge, trop long, caractères non encodables : rapportés', async () => {
    const result = await fillPdfAcroForm({
      pdfBytes: await formPdf(),
      mappings: [acro('a', 'Inconnu'), acro('b', 'Pays'), acro('c', 'Assurance'), acro('d', 'Limite'), acro('e', 'Court'), acro('f', 'Nom')],
      values: { a: 'x', b: 'Atlantide', c: 'Oui', d: 'trop long', e: 'Un texte beaucoup trop long pour quarante points', f: 'محمد' },
    });
    expect(result.filled).toBe(0);
    expect(Object.fromEntries(result.issues.map((issue) => [issue.fieldKey, issue.code]))).toEqual({
      a: 'FIELD_NOT_FOUND',
      b: 'OPTION_NOT_FOUND',
      c: 'FIELD_TYPE_UNSUPPORTED',
      d: 'OVERFLOW',
      e: 'OVERFLOW',
      f: 'UNSUPPORTED_CHARACTERS',
    });
  });

  it('valeur vide : champ laissé vide ; texte un peu large : taille automatique, jamais rogné', async () => {
    const empty = await fillPdfAcroForm({ pdfBytes: await formPdf(), mappings: [acro('nom', 'Nom')], values: { nom: '' } });
    expect(empty.filled).toBe(0);
    expect(empty.issues).toEqual([]);

    const wide = await fillPdfAcroForm({ pdfBytes: await formPdf(), mappings: [acro('nom', 'Nom')], values: { nom: 'Mohammed Abdelkrim El Mansouri Benhamou' } });
    expect(wide.issues).toEqual([]);
    expect(wide.filled).toBe(1);
  });
});

describe('pages de clauses (PDF)', () => {
  it('ajoute des pages A4 « Conditions complémentaires » sans toucher aux pages d’origine', async () => {
    const pdf = await PDFDocument.load(await blankPdf());
    const clauses = Array.from({ length: 12 }, (_, i) => ({
      title: `Article ${i + 1}`,
      content: 'Le locataire s’engage à respecter les conditions générales de location. '.repeat(8),
    }));
    const result = await appendClausePages(pdf, clauses);
    expect(result.issues).toEqual([]);
    expect(result.added).toBeGreaterThan(1);
    expect(pdf.getPageCount()).toBe(1 + result.added);
    const lastSize = pdf.getPage(pdf.getPageCount() - 1).getSize();
    expect(Math.round(lastSize.width)).toBe(595);
    expect(PDFName.of('Pages')).toBeDefined();
  });

  it('une clause avec des caractères non pris en charge est rapportée et non écrite ; sans clause, aucune page', async () => {
    const pdf = await PDFDocument.load(await blankPdf());
    expect((await appendClausePages(pdf, [])).added).toBe(0);
    const result = await appendClausePages(pdf, [{ title: 'Assurance', content: 'ضمان التأمين' }]);
    expect(result.added).toBe(0);
    expect(result.issues[0]).toMatchObject({ code: 'UNSUPPORTED_CHARACTERS' });
  });
});
