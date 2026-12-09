import { logger } from '@/lib/observability/logger';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { RenderError } from './errors';

/**
 * DocxTemplateAdapter : remplit les variables {{nom}} d'un modèle Word SANS toucher à sa mise en page ni à son texte juridique.
 *
 * Sécurité :
 *  - délimiteurs {{ }} uniquement ; le résolveur est écrit ici (pas celui par défaut de la bibliothèque) : une variable se
 *    résout par `Object.hasOwn` dans les valeurs préparées par le moteur, jamais par parcours de propriétés
 *    (`constructor`, `__proto__`… donnent une valeur vide et sont rapportées) ;
 *  - aucune expression, aucun filtre, aucun module d'insertion de contenu brut : les valeurs sont du TEXTE, échappé en XML ;
 *  - le document d'origine n'est jamais modifié : le remplissage travaille sur une copie en mémoire.
 * Les blocs {{#section}}…{{/section}} servent aux sections facultatives (booléen) et à la liste {{#clauses}}…{{/clauses}}
 * (éléments { title, content }). Une variable absente des valeurs est rendue VIDE et rapportée : rien n'est inventé.
 */

export type DocxFillInput = {
  originalBytes: Uint8Array;
  /** Valeur finale de chaque variable (déjà formatée et assainie par le moteur) */
  values: Readonly<Record<string, string>>;
  /** Sections facultatives : clé → affichée ou non */
  sections?: Readonly<Record<string, boolean>>;
  /** Clauses activées, dont le texte a déjà reçu ses variables */
  clauses?: ReadonlyArray<{ title: string; content: string }>;
};

export type DocxFillResult = {
  bytes: Uint8Array;
  /** Variables du document qui n'ont aucune valeur dans le moteur (rendues vides) */
  unknown: string[];
};

export function fillDocx(input: DocxFillInput): DocxFillResult {
  const sections = input.sections ?? {};
  const clauses = input.clauses ?? [];
  const unknown = new Set<string>();

  // Données exposées au modèle : valeurs, sections et clauses, rien d'autre
  const root: Record<string, unknown> = Object.create(null);
  Object.assign(root, input.values);
  root.clauses = clauses.map((clause) => ({ title: clause.title, content: clause.content }));

  const resolve = (tag: string, scope: unknown) => {
    const name = tag.trim();
    // Élément courant d'une boucle (clauses) : titre et contenu seulement
    if (scope && typeof scope === 'object' && scope !== root && Object.hasOwn(scope as object, name)) return (scope as Record<string, unknown>)[name];
    if (Object.hasOwn(sections, name)) return sections[name];
    if (name === 'clauses') return root.clauses;
    if (Object.hasOwn(input.values, name)) return input.values[name];
    unknown.add(name);
    return '';
  };

  try {
    const zip = new PizZip(input.originalBytes as unknown as Uint8Array);
    const doc = new Docxtemplater(zip, {
      delimiters: { start: '{{', end: '}}' },
      linebreaks: true,
      paragraphLoop: true,
      parser: (tag: string) => ({ get: (scope: unknown) => resolve(tag, scope) }),
      nullGetter: () => '',
    });
    doc.render(root);
    const bytes = doc.getZip().generate({ type: 'uint8array', compression: 'DEFLATE' }) as Uint8Array;
    return { bytes, unknown: [...unknown] };
  } catch (error) {
    // Le détail de la bibliothèque peut citer des extraits du document : jamais renvoyé, jamais journalisé tel quel
    logger.error('contracts.remplissage_docx_impossible', { detail: error instanceof Error ? error.name : 'erreur' });
    throw new RenderError('DOCX_TEMPLATE_INVALID');
  }
}
