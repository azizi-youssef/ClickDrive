import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { docxPartText } from '@/tests/fixtures/contract-documents';
import { fillDocx } from './adapters/docx.adapter';
import { buildContractData } from './contract-data';
import { analyzePlaceholders, extractPlaceholders } from './engine';
import { CONTRACT_FIELDS } from './fields';
import { DOCX_MIME, validateContractFile } from './file-validation';
import { buildSampleContractDocx, SAMPLE_TEMPLATE_FILE_NAME } from './sample-template';

describe('modèle Word d’exemple', () => {
  const bytes = buildSampleContractDocx();

  it('place toutes les variables du registre, et seulement elles', () => {
    const files = unzipSync(bytes, { filter: (file) => file.name === 'word/document.xml' });
    const variables = extractPlaceholders(new TextDecoder().decode(files['word/document.xml']));
    expect([...variables].sort()).toEqual(CONTRACT_FIELDS.map((field) => field.path).sort());
    expect(analyzePlaceholders(variables, []).unknown).toEqual([]);
    expect(docxPartText(bytes)).toContain('Nom complet du locataire : {{customer.full_name}}');
  });

  it('passe la validation d’import de ClickDrive', async () => {
    const result = await validateContractFile({ bytes, fileName: SAMPLE_TEMPLATE_FILE_NAME, declaredMime: DOCX_MIME });
    expect(result.format).toBe('DOCX');
  });

  it('se remplit sans variable inconnue', () => {
    const data = buildContractData({
      agency: { name: 'Agence Nador' },
      booking: { reference: 'CD-1', customer_name: 'Karim Benali' },
      vehicle: { brand: 'Dacia', fuel: 'DIESEL' },
      details: null,
      today: '2028-03-05',
    });
    const values = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === null ? '' : String(value)]));
    const filled = fillDocx({ originalBytes: bytes, values });
    expect(filled.unknown).toEqual([]);
    expect(docxPartText(filled.bytes)).toContain('Carburant (type) : Diesel');
    expect(docxPartText(filled.bytes)).not.toContain('{{');
  });
});
