import { RenderError } from './errors';

/**
 * Conversion DOCX → PDF par un service Gotenberg / LibreOffice que la plateforme exploite (hors hébergeur serverless).
 *
 * Configuration (serveur uniquement) :
 *   CONTRACT_PDF_RENDERER_URL    adresse de base du service (https obligatoire en production, hors localhost)
 *   CONTRACT_PDF_RENDERER_TOKEN  jeton facultatif envoyé en « Authorization: Bearer » (proxy d'authentification devant le service)
 *
 * Le document envoyé contient les données du client : l'adresse ne vient JAMAIS du navigateur ni d'une donnée de la base,
 * seulement de l'environnement ; le nom du fichier est fixe ; rien du contenu n'est journalisé.
 * La réponse est bornée en taille et doit être un PDF.
 */

export type RendererConfig = { baseUrl: string; token?: string; timeoutMs?: number };

const MAX_PDF_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 45_000;

export function rendererConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RendererConfig | null {
  const raw = env.CONTRACT_PDF_RENDERER_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (local || env.NODE_ENV !== 'production'))) return null;
  return { baseUrl: url.toString().replace(/\/$/, ''), token: env.CONTRACT_PDF_RENDERER_TOKEN?.trim() || undefined };
}

export async function convertDocxToPdf(
  docx: Uint8Array,
  config: RendererConfig,
  fetchImpl: typeof fetch = fetch
): Promise<Uint8Array> {
  const form = new FormData();
  form.append('files', new Blob([docx as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'contract.docx');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}/forms/libreoffice/convert`, {
      method: 'POST',
      body: form,
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : undefined,
      signal: controller.signal,
      redirect: 'error',
    });
  } catch {
    // Réseau, délai dépassé, redirection : indisponible (la tentative pourra être rejouée)
    throw new RenderError('RENDERER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 500 || response.status === 429 || response.status === 408) throw new RenderError('RENDERER_UNAVAILABLE');
  if (!response.ok) throw new RenderError('RENDERER_REJECTED');

  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_PDF_BYTES) throw new RenderError('RENDER_OUTPUT_INVALID');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PDF_BYTES || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') {
    throw new RenderError('RENDER_OUTPUT_INVALID');
  }
  return bytes;
}
