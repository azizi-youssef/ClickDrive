/** Erreurs des adaptateurs de document : un code stable et un message en français, sans contenu du document ni donnée personnelle */

export type RenderErrorCode =
  | 'DOCX_TEMPLATE_INVALID'
  | 'PDF_TEMPLATE_INVALID'
  | 'RENDERER_NOT_CONFIGURED'
  | 'RENDERER_UNAVAILABLE'
  | 'RENDERER_REJECTED'
  | 'RENDER_OUTPUT_INVALID';

const MESSAGES: Record<RenderErrorCode, string> = {
  DOCX_TEMPLATE_INVALID: 'Le modèle Word contient une variable mal formée ou non fermée.',
  PDF_TEMPLATE_INVALID: 'Le modèle PDF n’a pas pu être traité.',
  RENDERER_NOT_CONFIGURED: 'La conversion des modèles Word en PDF n’est pas configurée.',
  RENDERER_UNAVAILABLE: 'Le service de conversion en PDF est indisponible. Réessayez dans un instant.',
  RENDERER_REJECTED: 'Le service de conversion a refusé le document.',
  RENDER_OUTPUT_INVALID: 'Le document généré n’a pas passé le contrôle de validité.',
};

export class RenderError extends Error {
  readonly code: RenderErrorCode;
  constructor(code: RenderErrorCode) {
    super(MESSAGES[code]);
    this.name = 'RenderError';
    this.code = code;
  }
}

/** Problème propre à un champ lors du remplissage (débordement, caractères non pris en charge, champ absent du PDF) */
export type FillIssueCode = 'FIELD_NOT_FOUND' | 'FIELD_TYPE_UNSUPPORTED' | 'UNSUPPORTED_CHARACTERS' | 'OVERFLOW' | 'OUT_OF_PAGE' | 'OPTION_NOT_FOUND';

export type FillIssue = { fieldKey: string; code: FillIssueCode; message: string };
