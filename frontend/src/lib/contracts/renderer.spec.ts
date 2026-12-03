import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { buildDocx, docxPartText, paragraph, pdfContainsText } from '@/tests/fixtures/contract-documents';
import { convertDocxToPdf, rendererConfigFromEnv } from './adapters/pdf-renderer';
import type { FieldMapping } from './engine';
import { MAX_GENERATED_PAGES, validateGeneratedPdf } from './generated-validation';
import { renderContractDocument } from './renderer';

async function pdfOf(pages = 1, build?: (pdf: PDFDocument) => void): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) pdf.addPage();
  build?.(pdf);
  return pdf.save();
}

const fetchReturning = (response: Response | (() => Response)) =>
  vi.fn(async () => (typeof response === 'function' ? response() : response)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe('rendererConfigFromEnv', () => {
  const env = (values: Record<string, string>) => ({ NODE_ENV: 'production', ...values }) as unknown as NodeJS.ProcessEnv;

  it('absent ou invalide : non configuré', () => {
    expect(rendererConfigFromEnv(env({}))).toBeNull();
    expect(rendererConfigFromEnv(env({ CONTRACT_PDF_RENDERER_URL: 'pas une url' }))).toBeNull();
    expect(rendererConfigFromEnv(env({ CONTRACT_PDF_RENDERER_URL: 'ftp://renderer.test' }))).toBeNull();
  });

  it('production : https obligatoire (http refusé hors localhost) ; développement : http accepté', () => {
    expect(rendererConfigFromEnv(env({ CONTRACT_PDF_RENDERER_URL: 'http://renderer.interne:3000' }))).toBeNull();
    expect(rendererConfigFromEnv(env({ CONTRACT_PDF_RENDERER_URL: 'https://renderer.example.test/', CONTRACT_PDF_RENDERER_TOKEN: ' secret ' }))).toEqual({
      baseUrl: 'https://renderer.example.test',
      token: 'secret',
    });
    expect(rendererConfigFromEnv(env({ CONTRACT_PDF_RENDERER_URL: 'http://localhost:3001' }))?.baseUrl).toBe('http://localhost:3001');
    expect(rendererConfigFromEnv({ NODE_ENV: 'development', CONTRACT_PDF_RENDERER_URL: 'http://renderer.interne:3000' } as unknown as NodeJS.ProcessEnv)).not.toBeNull();
  });
});

describe('convertDocxToPdf (service Gotenberg)', () => {
  const config = { baseUrl: 'https://renderer.example.test', token: 'jeton' };
  const docx = buildDocx(paragraph('Contrat'));

  it('envoie le DOCX sous un nom fixe, avec le jeton, et renvoie le PDF', async () => {
    const pdf = await pdfOf();
    const fetchMock = fetchReturning(new Response(pdf as BodyInit, { status: 200 }));
    const result = await convertDocxToPdf(docx, config, fetchMock);
    expect(new TextDecoder().decode(result.subarray(0, 5))).toBe('%PDF-');

    const [url, init] = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://renderer.example.test/forms/libreoffice/convert');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer jeton');
    const file = (init.body as FormData).get('files') as File;
    expect(file.name).toBe('contract.docx');
  });

  it('erreur serveur, surcharge, réseau : indisponible (rejouable) ; refus 4xx : rejeté ; réponse non PDF : sortie invalide', async () => {
    const code = async (response: Response | (() => never)) => {
      try {
        await convertDocxToPdf(docx, config, typeof response === 'function' ? (response as never) : fetchReturning(response));
      } catch (error) {
        return (error as { code: string }).code;
      }
      return 'OK';
    };
    expect(await code(new Response('', { status: 503 }))).toBe('RENDERER_UNAVAILABLE');
    expect(await code(new Response('', { status: 429 }))).toBe('RENDERER_UNAVAILABLE');
    expect(await code((() => { throw new Error('ECONNREFUSED'); }) as never)).toBe('RENDERER_UNAVAILABLE');
    expect(await code(new Response('mauvais fichier', { status: 400 }))).toBe('RENDERER_REJECTED');
    expect(await code(new Response('<html>erreur</html>', { status: 200 }))).toBe('RENDER_OUTPUT_INVALID');
    expect(await code(new Response('', { status: 200 }))).toBe('RENDER_OUTPUT_INVALID');
  });

  it('un message d’erreur ne contient jamais le contenu du document', async () => {
    const error = await convertDocxToPdf(buildDocx(paragraph('CIN AB123456 confidentiel')), config, fetchReturning(new Response('', { status: 500 }))).catch((e: Error) => e);
    expect((error as Error).message).not.toMatch(/AB123456|confidentiel/);
  });
});

describe('validateGeneratedPdf (ContractValidator)', () => {
  it('PDF valide : empreinte SHA-256, taille et nombre de pages', async () => {
    const bytes = await pdfOf(3);
    const info = await validateGeneratedPdf(bytes);
    expect(info).toMatchObject({ pageCount: 3, size: bytes.length });
    expect(info.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await validateGeneratedPdf(bytes)).sha256).toBe(info.sha256);
  });

  it('refuse vide, non PDF, tronqué, chiffré, avec JavaScript, trop de pages', async () => {
    const reject = async (bytes: Uint8Array) => {
      try {
        await validateGeneratedPdf(bytes);
      } catch (error) {
        return (error as { code: string }).code;
      }
      return 'OK';
    };
    expect(await reject(new Uint8Array(0))).toBe('RENDER_OUTPUT_INVALID');
    expect(await reject(new TextEncoder().encode('<html>'))).toBe('RENDER_OUTPUT_INVALID');
    const valid = await pdfOf();
    expect(await reject(valid.slice(0, 120))).toBe('RENDER_OUTPUT_INVALID');

    const encrypted = await PDFDocument.create();
    encrypted.addPage();
    encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFString.of('x'), U: PDFString.of('y'), P: -4 }));
    expect(await reject(await encrypted.save())).toBe('RENDER_OUTPUT_INVALID');

    const withScript = await pdfOf(1, (pdf) => {
      pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.register(pdf.context.obj({ Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.alert(1)') })));
    });
    expect(await reject(withScript)).toBe('RENDER_OUTPUT_INVALID');
    expect(await reject(await pdfOf(MAX_GENERATED_PAGES + 1))).toBe('RENDER_OUTPUT_INVALID');
  });
});

describe('renderContractDocument (orchestrateur)', () => {
  const values = { nom: 'Karim Benali', ref: 'CD-2028-000123' };
  const overlay: FieldMapping = {
    fieldKey: 'nom',
    sourcePath: 'customer.full_name',
    mappingType: 'OVERLAY',
    required: true,
    target: { page: 1, x: 72, y: 100, width: 200, height: 16 },
  };

  it('DOCX sans service de conversion : DOCX rempli seulement, jamais présenté comme un PDF', async () => {
    const result = await renderContractDocument({
      fileFormat: 'DOCX',
      originalBytes: buildDocx(paragraph('Locataire {{nom}} — {{inconnue}}')),
      mappings: [],
      values,
    });
    expect(result.kind).toBe('DOCX_ONLY');
    if (result.kind !== 'DOCX_ONLY') return;
    expect(result.reason).toBe('RENDERER_NOT_CONFIGURED');
    expect(docxPartText(result.docxBytes)).toBe('Locataire Karim Benali — ');
    expect(result.unknownVariables).toEqual(['inconnue']);
  });

  it('DOCX avec service de conversion : PDF contrôlé (empreinte, pages) ; le service ne reçoit que le DOCX rempli', async () => {
    const converted = await pdfOf(2);
    const fetchMock = fetchReturning(new Response(converted as BodyInit, { status: 200 }));
    const result = await renderContractDocument({
      fileFormat: 'DOCX',
      originalBytes: buildDocx(paragraph('Locataire {{nom}}')),
      mappings: [],
      values,
      renderer: { baseUrl: 'https://renderer.example.test' },
      fetchImpl: fetchMock,
    });
    expect(result.kind).toBe('PDF');
    if (result.kind !== 'PDF') return;
    expect(result.info).toMatchObject({ pageCount: 2 });
    const sent = ((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body as FormData;
    const file = sent.get('files') as File;
    expect(docxPartText(new Uint8Array(await file.arrayBuffer()))).toBe('Locataire Karim Benali');
  });

  it('service de conversion qui renvoie un document invalide : refus (rien n’est stocké)', async () => {
    await expect(
      renderContractDocument({
        fileFormat: 'DOCX',
        originalBytes: buildDocx(paragraph('{{nom}}')),
        mappings: [],
        values,
        renderer: { baseUrl: 'https://renderer.example.test' },
        fetchImpl: fetchReturning(new Response('%PDF-1.4 cassé', { status: 200 })),
      })
    ).rejects.toMatchObject({ code: 'RENDER_OUTPUT_INVALID' });
  });

  it('PDF par surimpression + clauses : PDF contrôlé, clauses ajoutées avec leurs variables remplacées', async () => {
    const result = await renderContractDocument({
      fileFormat: 'PDF_OVERLAY',
      originalBytes: await pdfOf(1),
      mappings: [overlay],
      values,
      clauses: [{ title: 'Référence', content: 'Dossier {{ref}} ouvert pour {{nom}} {{inconnue}}.' }],
    });
    expect(result.kind).toBe('PDF');
    if (result.kind !== 'PDF') return;
    expect(result.issues).toEqual([]);
    expect(result.info.pageCount).toBe(2);
    expect(result.unknownVariables).toEqual(['inconnue']);
    expect(await pdfContainsText(result.bytes, 'Karim Benali')).toBe(true);
    expect(await pdfContainsText(result.bytes, 'Dossier CD-2028-000123 ouvert pour Karim Benali .')).toBe(true);
  });

  it('problème de remplissage : rapporté avec le PDF produit, jamais corrigé en silence', async () => {
    const result = await renderContractDocument({
      fileFormat: 'PDF_OVERLAY',
      originalBytes: await pdfOf(1),
      mappings: [overlay],
      values: { nom: 'محمد العلوي' },
    });
    expect(result.kind).toBe('PDF');
    if (result.kind !== 'PDF') return;
    expect(result.issues).toEqual([expect.objectContaining({ fieldKey: 'nom', code: 'UNSUPPORTED_CHARACTERS' })]);
    expect(result.filled).toBe(0);
  });

  it('modèle DOCX mal formé : erreur neutre', async () => {
    await expect(
      renderContractDocument({ fileFormat: 'DOCX', originalBytes: buildDocx(paragraph('{{nom')), mappings: [], values })
    ).rejects.toMatchObject({ code: 'DOCX_TEMPLATE_INVALID' });
  });
});
