import { prepareResolution } from './configuration.service';
import { rendererConfigFromEnv } from './adapters/pdf-renderer';
import { RenderError } from './adapters/errors';
import { renderContractDocument } from './renderer';
import { ContractServiceError, assertVersionOfTemplate } from './service-shared';

/**
 * Rendu d'essai d'une version de modèle (brouillon ou finalisée) sur UNE réservation réelle de l'agence : le document complet tel qu'il
 * serait généré, pour vérifier visuellement les positions, les débordements et les formats AVANT de figer la version.
 *
 * Rien n'est enregistré (ni fichier, ni contrat, ni événement) : le PDF est renvoyé directement à l'utilisateur habilité, sans cache.
 * Les champs manquants restent vides (jamais inventés) ; les problèmes de remplissage sont rapportés (422) pour être corrigés.
 */

export type PreviewRender =
  | { kind: 'document'; bytes: Uint8Array; contentType: string; fileName: string; missingCount: number }
  | { kind: 'issues'; issues: Array<{ fieldKey: string; code: string; message: string }> };

export async function renderPreview(agencyId: string, templateId: string, versionId: string, bookingId: string): Promise<PreviewRender> {
  await assertVersionOfTemplate(agencyId, templateId, versionId);
  const prepared = await prepareResolution({ agencyId, versionId, bookingId, withOriginal: true });
  if (!prepared.vehicleTypeMatches) {
    throw new ContractServiceError(409, 'TEMPLATE_VEHICLE_MISMATCH', 'Cette réservation concerne un autre type de véhicule que ce modèle.');
  }

  try {
    const rendered = await renderContractDocument({
      fileFormat: prepared.fileFormat,
      originalBytes: prepared.originalBytes as Uint8Array,
      mappings: prepared.mappings,
      values: prepared.renderValues,
      sections: prepared.sections,
      clauses: prepared.clauses,
      renderer: rendererConfigFromEnv(),
    });
    if (rendered.issues.length > 0) {
      return { kind: 'issues', issues: rendered.issues.map((issue) => ({ fieldKey: issue.fieldKey, code: issue.code, message: issue.message })) };
    }
    const missingCount = prepared.resolved.missing.length;
    return rendered.kind === 'PDF'
      ? { kind: 'document', bytes: rendered.bytes, contentType: 'application/pdf', fileName: 'apercu-contrat.pdf', missingCount }
      : {
          kind: 'document',
          bytes: rendered.docxBytes,
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          fileName: 'apercu-contrat.docx',
          missingCount,
        };
  } catch (error) {
    if (error instanceof RenderError) {
      const status = error.code === 'RENDERER_UNAVAILABLE' ? 503 : 422;
      throw new ContractServiceError(status, error.code, error.message);
    }
    throw error;
  }
}
