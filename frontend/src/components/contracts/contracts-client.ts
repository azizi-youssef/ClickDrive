/** Client des routes de contrats de l'espace agence : réponse normalisée, jamais d'exception pour une erreur métier */

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; code: string | null; details: Record<string, unknown> | null };

export async function callApi<T = unknown>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(url, { credentials: 'same-origin', ...init });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || body.success === false) {
      return {
        ok: false,
        status: response.status,
        message: typeof body.error === 'string' ? body.error : 'Une erreur est survenue. Réessayez dans un instant.',
        code: typeof body.code === 'string' ? body.code : null,
        details: body.details && typeof body.details === 'object' ? (body.details as Record<string, unknown>) : null,
      };
    }
    return { ok: true, data: (body.data ?? body) as T };
  } catch {
    return { ok: false, status: 0, message: 'Connexion impossible. Vérifiez votre réseau puis réessayez.', code: null, details: null };
  }
}

export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const contractsBase = (agencyId: string) => `/api/agencies/${agencyId}/contracts`;

export type ContractPermissions = { read: boolean; manage: boolean; generate: boolean; sign: boolean; archive: boolean };

export const NO_CONTRACT_PERMISSIONS: ContractPermissions = { read: false, manage: false, generate: false, sign: false, archive: false };

export const CONTRACT_STATUS_LABELS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  PENDING_CUSTOMER_INFO: { label: 'Informations client à compléter', tone: 'warning' },
  READY_FOR_GENERATION: { label: 'Prêt à générer', tone: 'info' },
  GENERATING: { label: 'Génération en cours', tone: 'info' },
  GENERATED: { label: 'Généré', tone: 'info' },
  UNDER_REVIEW: { label: 'En relecture', tone: 'warning' },
  READY_FOR_SIGNATURE: { label: 'Prêt pour la signature', tone: 'info' },
  SIGNED: { label: 'Signé', tone: 'success' },
  ARCHIVED: { label: 'Archivé', tone: 'neutral' },
  VOIDED: { label: 'Annulé', tone: 'danger' },
};

export const TEMPLATE_STATUS_LABELS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  DRAFT: { label: 'Brouillon', tone: 'warning' },
  ACTIVE: { label: 'Actif', tone: 'success' },
  INACTIVE: { label: 'Inactif', tone: 'neutral' },
  ARCHIVED: { label: 'Archivé', tone: 'neutral' },
};

export const EVENT_LABELS: Record<string, string> = {
  CONTRACT_CREATED: 'Contrat créé',
  CUSTOMER_INFO_REQUIRED: 'Informations client manquantes',
  CUSTOMER_INFO_COMPLETE: 'Informations client complètes',
  CONTRACT_CUSTOMER_INFO_SUBMITTED: 'Informations reçues du client',
  GENERATION_STARTED: 'Génération lancée',
  GENERATION_FAILED: 'Échec de génération',
  CONTRACT_GENERATED: 'Contrat généré',
  REGENERATION_REQUESTED: 'Regénération demandée',
  REVIEW_STARTED: 'Relecture commencée',
  MARKED_READY_FOR_SIGNATURE: 'Marqué prêt pour la signature',
  CONTRACT_SIGNED: 'Signature physique confirmée',
  CONTRACT_ARCHIVED: 'Contrat archivé',
  CONTRACT_VOIDED: 'Contrat annulé',
};

export const VEHICLE_TYPE_LABELS: Record<string, string> = { CAR: 'Voiture', MOTORCYCLE: 'Moto' };
export const LANGUAGE_LABELS: Record<string, string> = { fr: 'Français', en: 'Anglais', es: 'Espagnol', de: 'Allemand', nl: 'Néerlandais', ar: 'Arabe' };

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} o`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} Ko`;
  return `${(size / 1024 / 1024).toFixed(1)} Mo`;
}
