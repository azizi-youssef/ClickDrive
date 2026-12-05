import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { PDFDict, PDFDocument, PDFName, PDFStream, EncryptedPDFError } from 'pdf-lib';

/**
 * Validation des documents importés comme modèles de contrat : DOCX, PDF avec champs de formulaire (AcroForm) et
 * PDF ordinaire (positionnement par surimpression).
 *
 * Contrôles, dans cet ordre : taille, nom et extension, signature binaire réelle (jamais le seul type MIME déclaré),
 * cohérence extension / signature / type déclaré, puis contenu :
 *  - DOCX : répertoire ZIP lu SANS décompresser (nombre d'entrées, tailles, ratio de compression, chemins, chiffrement),
 *    macros, objets OLE / ActiveX, relations externes dangereuses, DTD / entités XML ;
 *  - PDF : intégrité (chargement complet), chiffrement, nombre de pages, JavaScript, lancement d'applications, fichiers
 *    joints, formulaires XFA, champs AcroForm.
 * Un document refusé renvoie un code stable et un message en français sans détail technique.
 * Les PDF numérisés (images sans texte) sont acceptés mais signalés : aucun OCR n'est fourni.
 */

export const MAX_TEMPLATE_BYTES = 4 * 1024 * 1024; // sous la limite de corps de requête de l'hébergeur (4,5 Mo)
export const MAX_PDF_PAGES = 50;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ENTRY_UNCOMPRESSED = 40 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 120 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 250;
const MAX_XML_PART = 8 * 1024 * 1024;
const MAX_XML_TOTAL = 24 * 1024 * 1024;

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export type ContractFileFormat = 'DOCX' | 'PDF_ACROFORM' | 'PDF_OVERLAY';

export type ContractFileErrorCode =
  | 'FILE_EMPTY'
  | 'FILE_TOO_LARGE'
  | 'NAME_INVALID'
  | 'UNSUPPORTED_TYPE'
  | 'TYPE_MISMATCH'
  | 'DOCX_CORRUPT'
  | 'DOCX_ZIP_UNSAFE'
  | 'DOCX_MACROS'
  | 'DOCX_EMBEDDED_OBJECTS'
  | 'DOCX_EXTERNAL_RELATIONSHIP'
  | 'XML_DTD_FORBIDDEN'
  | 'PDF_CORRUPT'
  | 'PDF_ENCRYPTED'
  | 'PDF_TOO_MANY_PAGES'
  | 'PDF_ACTIVE_CONTENT'
  | 'PDF_XFA_UNSUPPORTED';

const MESSAGES: Record<ContractFileErrorCode, string> = {
  FILE_EMPTY: 'Le fichier est vide.',
  FILE_TOO_LARGE: 'Le fichier dépasse la taille maximale de 4 Mo.',
  NAME_INVALID: 'Le nom du fichier est invalide.',
  UNSUPPORTED_TYPE: 'Format non pris en charge. Importez un document Word (.docx) ou un PDF.',
  TYPE_MISMATCH: 'Le contenu du fichier ne correspond pas à son extension ou à son type.',
  DOCX_CORRUPT: 'Le document Word est corrompu ou illisible. Ré-enregistrez-le au format .docx puis réessayez.',
  DOCX_ZIP_UNSAFE: 'Le document Word contient une structure interne non autorisée.',
  DOCX_MACROS: 'Le document contient des macros. Enregistrez-le en .docx sans macros (pas .docm).',
  DOCX_EMBEDDED_OBJECTS: 'Le document contient des objets intégrés (OLE, ActiveX) non autorisés.',
  DOCX_EXTERNAL_RELATIONSHIP: 'Le document référence un modèle ou une ressource externe, ce qui n’est pas autorisé.',
  XML_DTD_FORBIDDEN: 'Le document contient une déclaration XML non autorisée.',
  PDF_CORRUPT: 'Le PDF est corrompu ou illisible. Ré-exportez-le depuis votre logiciel puis réessayez.',
  PDF_ENCRYPTED: 'Le PDF est protégé par mot de passe ou chiffré. Importez une version non protégée.',
  PDF_TOO_MANY_PAGES: `Le PDF dépasse ${MAX_PDF_PAGES} pages.`,
  PDF_ACTIVE_CONTENT: 'Le PDF contient du contenu actif (JavaScript, lancement d’application, fichier joint) non autorisé.',
  PDF_XFA_UNSUPPORTED: 'Ce PDF utilise un formulaire dynamique XFA, non pris en charge. Importez la version AcroForm ou un PDF ordinaire.',
};

export class ContractFileError extends Error {
  readonly code: ContractFileErrorCode;
  constructor(code: ContractFileErrorCode) {
    super(MESSAGES[code]);
    this.name = 'ContractFileError';
    this.code = code;
  }
}

export type ContractFileWarning =
  | { code: 'LIKELY_SCANNED'; message: string }
  | { code: 'NOT_A4'; message: string }
  | { code: 'CONTAINS_SIGNATURE_FIELD'; message: string }
  | { code: 'EXTERNAL_HYPERLINKS'; message: string }
  | { code: 'FORM_UNREADABLE'; message: string };

export type AcroField = { name: string; type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'list' | 'button' | 'signature' | 'other' };

export type ValidatedContractFile = {
  format: ContractFileFormat;
  /** Nom nettoyé (sans chemin), pour l'affichage */
  fileName: string;
  mimeType: 'application/pdf' | typeof DOCX_MIME;
  size: number;
  sha256: string;
  /** Pages du PDF ; null pour un DOCX (nombre de pages connu seulement après rendu) */
  pageCount: number | null;
  acroFields: AcroField[];
  /** Variables {{...}} repérées dans un DOCX (analyse indicative, validée à la phase suivante) */
  placeholders: string[];
  warnings: ContractFileWarning[];
};

export function sanitizeFileName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? '';
  // Caractères de contrôle, ou nom vide / trop long
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned || cleaned.length > 200 || cleaned === '.' || cleaned === '..') return null;
  return cleaned;
}

/* ───────────────────────── DOCX ───────────────────────── */

type ZipEntry = { name: string; compressedSize: number; size: number; encrypted: boolean; method: number };

/** Lit le répertoire central du ZIP sans rien décompresser */
function readZipDirectory(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = 22;
  let eocd = -1;
  for (let i = bytes.length - minEocd; i >= Math.max(0, bytes.length - minEocd - 0xffff); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ContractFileError('DOCX_CORRUPT');

  const total = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  // ZIP64 : jamais nécessaire pour un contrat de moins de 4 Mo
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ContractFileError('DOCX_ZIP_UNSAFE');
  if (total === 0 || total > MAX_ZIP_ENTRIES) throw new ContractFileError('DOCX_ZIP_UNSAFE');
  if (cdOffset + cdSize > eocd) throw new ContractFileError('DOCX_CORRUPT');

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < total; n += 1) {
    if (p + 46 > cdOffset + cdSize || view.getUint32(p, true) !== 0x02014b50) throw new ContractFileError('DOCX_CORRUPT');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    if (p + 46 + nameLength > cdOffset + cdSize) throw new ContractFileError('DOCX_CORRUPT');
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    entries.push({ name, compressedSize, size, encrypted: (flags & 1) === 1, method });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function inspectZipStructure(entries: ZipEntry[]): void {
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    // Chemins : jamais absolu, jamais de remontée de dossier, pas de séparateur Windows, pas de doublon (confusion d'analyseurs)
    if (
      entry.name.startsWith('/') ||
      entry.name.includes('\\') ||
      entry.name.split('/').includes('..') ||
      /[\u0000-\u001f]/.test(entry.name) ||
      seen.has(lower)
    ) {
      throw new ContractFileError('DOCX_ZIP_UNSAFE');
    }
    seen.add(lower);
    if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) throw new ContractFileError('DOCX_ZIP_UNSAFE');
    if (entry.size > MAX_ENTRY_UNCOMPRESSED) throw new ContractFileError('DOCX_ZIP_UNSAFE');
    // Bombe de décompression : ratio déclaré anormal
    if (entry.compressedSize > 0 && entry.size / entry.compressedSize > MAX_COMPRESSION_RATIO && entry.size > 1024 * 1024) {
      throw new ContractFileError('DOCX_ZIP_UNSAFE');
    }
    total += entry.size;
    if (total > MAX_TOTAL_UNCOMPRESSED) throw new ContractFileError('DOCX_ZIP_UNSAFE');

    if (lower.includes('vbaproject') || lower.endsWith('vbadata.xml') || lower.endsWith('.vba')) throw new ContractFileError('DOCX_MACROS');
    if (lower.startsWith('word/embeddings/') || lower.startsWith('word/activex/') || lower.endsWith('.ole') || lower.endsWith('.exe') || lower.endsWith('.dll')) {
      throw new ContractFileError('DOCX_EMBEDDED_OBJECTS');
    }
  }
  const names = new Set(entries.map((entry) => entry.name));
  if (!names.has('[Content_Types].xml') || !names.has('word/document.xml')) throw new ContractFileError('DOCX_CORRUPT');
}

// Parties lues : le contenu (corps, en-têtes, pieds de page, notes) et TOUTES les relations (document, en-têtes, pieds de
// page, réglages : c'est dans word/_rels/settings.xml.rels que Word range le modèle attaché distant)
const isContentPart = (name: string) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name);
const isRelsPart = (name: string) => /^(word\/_rels\/[^/]+\.rels|_rels\/\.rels)$/.test(name);

function validateDocx(bytes: Uint8Array): { placeholders: string[]; warnings: ContractFileWarning[] } {
  const entries = readZipDirectory(bytes);
  inspectZipStructure(entries);

  const wanted = new Set(['[Content_Types].xml', ...entries.map((entry) => entry.name).filter((name) => isContentPart(name) || isRelsPart(name))]);
  const declared = new Map(entries.map((entry) => [entry.name, entry.size]));
  let readTotal = 0;
  for (const name of wanted) {
    const size = declared.get(name) ?? 0;
    readTotal += size;
    if (size > MAX_XML_PART || readTotal > MAX_XML_TOTAL) throw new ContractFileError('DOCX_ZIP_UNSAFE');
  }
  let parts: Record<string, Uint8Array>;
  try {
    // Seules ces parties sont décompressées, bornées par leur taille déclarée (une taille mensongère fait échouer)
    parts = unzipSync(bytes, { filter: (file) => wanted.has(file.name) && file.originalSize <= MAX_XML_PART });
  } catch {
    throw new ContractFileError('DOCX_CORRUPT');
  }
  for (const name of wanted) {
    if (!parts[name] || parts[name].length !== declared.get(name)) throw new ContractFileError('DOCX_CORRUPT');
  }

  const decoder = new TextDecoder('utf-8');
  const contentTypes = decoder.decode(parts['[Content_Types].xml']);
  const documentXml = parts['word/document.xml'] ? decoder.decode(parts['word/document.xml']) : '';
  const contentParts = [...wanted].filter(isContentPart).map((name) => decoder.decode(parts[name]));
  const relsParts = [...wanted].filter(isRelsPart).map((name) => decoder.decode(parts[name]));

  for (const xml of [contentTypes, ...contentParts, ...relsParts]) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ContractFileError('XML_DTD_FORBIDDEN');
  }
  if (/macroEnabled|vnd\.ms-office\.vbaProject/i.test(contentTypes)) throw new ContractFileError('DOCX_MACROS');
  if (!/wordprocessingml\.document\.main\+xml/i.test(contentTypes) || !/<w:body[\s>]/.test(documentXml)) {
    throw new ContractFileError('DOCX_CORRUPT');
  }

  const warnings: ContractFileWarning[] = [];
  let hasExternalLinks = false;
  for (const match of relsParts.flatMap((xml) => [...xml.matchAll(/<Relationship\b[^>]*>/g)])) {
    const tag = match[0];
    if (!/TargetMode\s*=\s*"External"/i.test(tag)) continue;
    const type = /Type\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? '';
    // Un lien hypertexte reste inerte ; modèle attaché, objet OLE, image distante, cadre ou sous-document ne le sont pas
    if (/\/hyperlink$/i.test(type)) hasExternalLinks = true;
    else throw new ContractFileError('DOCX_EXTERNAL_RELATIONSHIP');
  }
  if (hasExternalLinks) {
    warnings.push({ code: 'EXTERNAL_HYPERLINKS', message: 'Le document contient des liens externes : ils sont conservés tels quels.' });
  }

  // Variables {{chemin}} : texte des runs concaténé (les balises de mise en forme coupent parfois un marqueur). Chaque partie
  // est lue séparément ; le corps, mais aussi les en-têtes et pieds de page, que le remplissage traite lui aussi.
  const placeholders = [
    ...new Set(contentParts.flatMap((xml) => [...xml.replace(/<[^>]+>/g, '').matchAll(/\{\{\s*([A-Za-z0-9_.]{1,80})\s*\}\}/g)].map((m) => m[1]))),
  ].sort();
  return { placeholders, warnings };
}

/* ───────────────────────── PDF ───────────────────────── */

const ACTIVE_KEYS = new Set(['JS', 'JavaScript', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'AF']);
const ACTIVE_ACTIONS = new Set(['JavaScript', 'Launch', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'Rendition', 'Movie', 'Sound', 'RichMediaExecute']);

function dictOf(object: unknown): PDFDict | undefined {
  if (object instanceof PDFDict) return object;
  if (object instanceof PDFStream) return object.dict;
  return undefined;
}

function classifyField(constructorName: string): AcroField['type'] {
  switch (constructorName) {
    case 'PDFTextField':
      return 'text';
    case 'PDFCheckBox':
      return 'checkbox';
    case 'PDFRadioGroup':
      return 'radio';
    case 'PDFDropdown':
      return 'dropdown';
    case 'PDFOptionList':
      return 'list';
    case 'PDFButton':
      return 'button';
    case 'PDFSignature':
      return 'signature';
    default:
      return 'other';
  }
}

/** Contenu actif d'un PDF chargé : tous les objets sont inspectés (y compris ceux des flux d'objets décompressés au chargement) */
export function assertNoActivePdfContent(pdf: PDFDocument): void {
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    const dict = dictOf(object);
    if (!dict) continue;
    for (const key of dict.keys()) {
      const name = key.decodeText();
      if (ACTIVE_KEYS.has(name)) throw new ContractFileError('PDF_ACTIVE_CONTENT');
      if (name === 'XFA') throw new ContractFileError('PDF_XFA_UNSUPPORTED');
    }
    const action = dict.get(PDFName.of('S'));
    if (action instanceof PDFName && ACTIVE_ACTIONS.has(action.decodeText())) throw new ContractFileError('PDF_ACTIVE_CONTENT');
  }
  const catalog = pdf.catalog;
  if (catalog.has(PDFName.of('Names'))) {
    const names = pdf.context.lookupMaybe(catalog.get(PDFName.of('Names')), PDFDict);
    if (names?.has(PDFName.of('JavaScript')) || names?.has(PDFName.of('EmbeddedFiles'))) throw new ContractFileError('PDF_ACTIVE_CONTENT');
  }
}

async function analyzePdf(bytes: Uint8Array): Promise<{
  pageCount: number;
  acroFields: AcroField[];
  warnings: ContractFileWarning[];
}> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, throwOnInvalidObject: true, updateMetadata: false });
  } catch (error) {
    const encrypted = error instanceof EncryptedPDFError || (error instanceof Error && /encrypted/i.test(error.message));
    throw new ContractFileError(encrypted ? 'PDF_ENCRYPTED' : 'PDF_CORRUPT');
  }
  // Un fichier chiffré peut aussi être détecté dans le dictionnaire de fin de fichier
  if (pdf.context.trailerInfo.Encrypt) throw new ContractFileError('PDF_ENCRYPTED');

  const pageCount = pdf.getPageCount();
  if (pageCount < 1) throw new ContractFileError('PDF_CORRUPT');
  if (pageCount > MAX_PDF_PAGES) throw new ContractFileError('PDF_TOO_MANY_PAGES');

  assertNoActivePdfContent(pdf);

  const warnings: ContractFileWarning[] = [];
  const acroFields: AcroField[] = [];
  try {
    for (const field of pdf.getForm().getFields()) {
      acroFields.push({ name: field.getName(), type: classifyField(field.constructor.name) });
    }
  } catch {
    warnings.push({ code: 'FORM_UNREADABLE', message: 'Les champs de formulaire de ce PDF n’ont pas pu être lus : il sera traité comme un PDF ordinaire.' });
  }
  if (acroFields.some((field) => field.type === 'signature')) {
    warnings.push({ code: 'CONTAINS_SIGNATURE_FIELD', message: 'Le PDF contient un champ de signature numérique : il ne sera pas rempli.' });
  }

  const first = pdf.getPage(0).getSize();
  const a4 = Math.abs(first.width - 595.28) <= 24 && Math.abs(first.height - 841.89) <= 24;
  if (!a4) {
    warnings.push({ code: 'NOT_A4', message: 'La première page n’est pas au format A4 : l’impression pour signature peut être mise à l’échelle.' });
  }

  // PDF numérisé probable : des images mais aucune police sur les premières pages
  const pages = pdf.getPages().slice(0, 3);
  const scanned = pages.length > 0 && pages.every((page) => {
    const resources = page.node.Resources();
    if (!resources) return false;
    const fonts = resources.lookupMaybe(PDFName.of('Font'), PDFDict);
    const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if ((fonts && fonts.keys().length > 0) || !xobjects) return false;
    return xobjects.keys().some((key) => {
      const object = xobjects.lookup(key);
      const subtype = dictOf(object)?.get(PDFName.of('Subtype'));
      return subtype instanceof PDFName && subtype.decodeText() === 'Image';
    });
  });
  if (scanned) {
    warnings.push({
      code: 'LIKELY_SCANNED',
      message: 'Ce PDF semble numérisé (images sans texte). Le positionnement des champs se fait visuellement ; la reconnaissance de texte (OCR) n’est pas disponible.',
    });
  }

  return { pageCount, acroFields, warnings };
}

/** Toute erreur imprévue du lecteur PDF (structure incohérente) est un document corrompu, jamais une erreur 500 */
async function validatePdf(bytes: Uint8Array): ReturnType<typeof analyzePdf> {
  try {
    return await analyzePdf(bytes);
  } catch (error) {
    if (error instanceof ContractFileError) throw error;
    throw new ContractFileError('PDF_CORRUPT');
  }
}

/* ───────────────────────── Point d'entrée ───────────────────────── */

export async function validateContractFile(input: {
  bytes: Uint8Array;
  fileName: string;
  declaredMime: string;
}): Promise<ValidatedContractFile> {
  const { bytes } = input;
  if (bytes.length === 0) throw new ContractFileError('FILE_EMPTY');
  if (bytes.length > MAX_TEMPLATE_BYTES) throw new ContractFileError('FILE_TOO_LARGE');

  const fileName = sanitizeFileName(input.fileName);
  if (!fileName) throw new ContractFileError('NAME_INVALID');
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1]?.toLowerCase();
  if (extension !== 'pdf' && extension !== 'docx') throw new ContractFileError('UNSUPPORTED_TYPE');

  // Signature binaire réelle : %PDF- en tête ou « PK\x03\x04 » (ZIP)
  const isPdf = bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if ((extension === 'pdf' && !isPdf) || (extension === 'docx' && !isZip)) throw new ContractFileError('TYPE_MISMATCH');

  // Type déclaré par le navigateur : absent ou générique accepté, contradictoire refusé
  const declared = input.declaredMime.split(';')[0].trim().toLowerCase();
  const expected = extension === 'pdf' ? 'application/pdf' : DOCX_MIME;
  if (declared && declared !== 'application/octet-stream' && declared !== expected) throw new ContractFileError('TYPE_MISMATCH');

  const sha256 = createHash('sha256').update(bytes).digest('hex');

  if (extension === 'docx') {
    const docx = validateDocx(bytes);
    return {
      format: 'DOCX',
      fileName,
      mimeType: DOCX_MIME,
      size: bytes.length,
      sha256,
      pageCount: null,
      acroFields: [],
      placeholders: docx.placeholders,
      warnings: docx.warnings,
    };
  }

  const pdf = await validatePdf(bytes);
  return {
    format: pdf.acroFields.some((field) => field.type !== 'signature' && field.type !== 'button') ? 'PDF_ACROFORM' : 'PDF_OVERLAY',
    fileName,
    mimeType: 'application/pdf',
    size: bytes.length,
    sha256,
    pageCount: pdf.pageCount,
    acroFields: pdf.acroFields,
    placeholders: [],
    warnings: pdf.warnings,
  };
}
