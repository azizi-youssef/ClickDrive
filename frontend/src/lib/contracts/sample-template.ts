import { strToU8, zipSync } from 'fflate';
import { CONTRACT_FIELDS, type FieldGroup } from './fields';

/**
 * Modèle Word d'exemple : un contrat minimal où chaque donnée du registre est déjà placée sous la forme `{{chemin}}`.
 * L'agence le télécharge, remplace le texte par le sien (en gardant les variables dont elle a besoin) et le réimporte.
 * Contenu entièrement construit ici à partir du registre : aucune donnée d'agence ni de client, aucun texte juridique.
 */

const GROUP_TITLES: Record<FieldGroup, string> = {
  agency: 'Le loueur',
  customer: 'Le locataire',
  vehicle: 'Le véhicule',
  booking: 'La location',
};

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const run = (text: string, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const paragraph = (text: string, bold = false) => `<w:p>${run(text, bold)}</w:p>`;

export const SAMPLE_TEMPLATE_FILE_NAME = 'modele-contrat-clickdrive.docx';

export function buildSampleContractDocx(): Uint8Array {
  const body: string[] = [
    paragraph('CONTRAT DE LOCATION — MODÈLE D’EXEMPLE', true),
    paragraph(
      'Remplacez ce texte par celui de votre contrat. Les variables entre doubles accolades, comme {{customer.full_name}}, sont remplies automatiquement ; ' +
        'supprimez celles dont vous n’avez pas besoin et gardez le reste de votre mise en page.'
    ),
  ];
  for (const group of Object.keys(GROUP_TITLES) as FieldGroup[]) {
    body.push(paragraph(GROUP_TITLES[group], true));
    for (const field of CONTRACT_FIELDS.filter((entry) => entry.group === group)) {
      body.push(paragraph(`${field.label} : {{${field.path}}}`));
    }
  }
  body.push(paragraph('Fait à ____________, le {{booking.contract_date}}'));
  body.push(paragraph('Signature du loueur : ____________            Signature du locataire : ____________'));

  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${WORD_NS}"><w:body>${body.join('')}</w:body></w:document>`
    ),
  });
}
