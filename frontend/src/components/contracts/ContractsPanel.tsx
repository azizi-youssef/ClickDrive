'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, FilePlus2, FileText, Loader2, Pencil, Plus, RefreshCw } from 'lucide-react';
import { ConfirmDialog, Modal } from '@/components/agency/shell/Dialog';
import { button, heading } from '@/lib/design/tokens';
import { StatusPill } from './BookingContractCard';
import { TemplateWizard } from './TemplateWizard';
import { VersionEditor } from './VersionEditor';
import {
  LANGUAGE_LABELS,
  TEMPLATE_STATUS_LABELS,
  VEHICLE_TYPE_LABELS,
  callApi,
  contractsBase,
  formatBytes,
  formatDateTime,
  jsonInit,
  type ContractPermissions,
} from './contracts-client';

type Version = {
  id: string;
  versionNumber: number;
  fileFormat: 'DOCX' | 'PDF_ACROFORM' | 'PDF_OVERLAY';
  fileName: string;
  fileSize: number;
  pageCount: number | null;
  changeSummary: string | null;
  finalizedAt: string | null;
  createdAt: string;
  isActive: boolean;
};
type Template = {
  id: string;
  name: string;
  vehicleType: string;
  language: string;
  status: string;
  activeVersionId: string | null;
  updatedAt: string;
  versions: Version[];
};

const FORMAT_SHORT: Record<Version['fileFormat'], string> = { DOCX: 'Word', PDF_ACROFORM: 'PDF à champs', PDF_OVERLAY: 'PDF positionné' };

type Pending = { kind: 'archive' | 'deactivate' | 'discard'; template: Template; version?: Version } | null;

/**
 * Documents et contrats : modèles de contrat de l'agence, leurs versions et leur état. Chaque agence importe SES contrats ;
 * rien n'est imposé par ClickDrive. Les boutons suivent les droits de la session ; l'API et la base décident.
 */
export function ContractsPanel({ agencyId, permissions }: { agencyId: string; permissions: ContractPermissions }) {
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ existing?: { templateId: string; name: string } } | null>(null);
  const [editing, setEditing] = useState<{ template: Template; version: Version } | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const base = contractsBase(agencyId);

  const load = useCallback(async () => {
    const result = await callApi<Template[]>(`${base}/templates`);
    if (result.ok) {
      setTemplates(result.data);
      setError(null);
    } else {
      setError(result.message);
      setTemplates((current) => current ?? []);
    }
  }, [base]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  async function act(template: Template, body: Record<string, unknown>, success: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await callApi(`${base}/templates/${template.id}/actions`, jsonInit('POST', body));
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    setNotice(success);
    await load();
    return true;
  }

  async function downloadOriginal(template: Template, version: Version) {
    setError(null);
    const result = await callApi<{ url: string }>(`${base}/templates/${template.id}/versions/${version.id}/original`);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // Lien temporaire (60 s) vers le stockage privé
    window.open(result.data.url, '_blank', 'noopener');
  }

  const latestFinalized = (template: Template) => [...template.versions].filter((version) => version.finalizedAt).sort((a, b) => b.versionNumber - a.versionNumber)[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={heading.page}>Modèles de contrat de location</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-secondary">
            Importez le contrat de location de votre agence : il est conservé tel quel et ClickDrive y ajoute les informations de la réservation.
            Un modèle actif par type de véhicule et par langue.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={button.secondary} onClick={() => void load()} aria-label="Actualiser la liste">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
          <a className={button.secondary} href={`${base}/templates/sample`} download>
            <Download className="h-4 w-4" aria-hidden="true" /> Modèle Word d’exemple
          </a>
          {permissions.manage && (
            <button type="button" className={button.primary} onClick={() => setWizard({})}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Nouveau modèle
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {templates === null ? (
        <p aria-busy="true" className="flex items-center gap-2 text-sm text-ink-secondary">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Chargement des modèles…
        </p>
      ) : templates.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <FileText className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
          <p className="mt-3 font-semibold text-ink">Aucun modèle de contrat</p>
          <p className="mt-1 text-sm text-ink-secondary">Importez votre contrat (Word ou PDF) pour générer automatiquement les contrats de vos réservations.</p>
          {permissions.manage && (
            <button type="button" className={`${button.primary} mt-4`} onClick={() => setWizard({})}>
              <FilePlus2 className="h-4 w-4" aria-hidden="true" /> Importer un modèle
            </button>
          )}
        </div>
      ) : (
        <ul className="space-y-4">
          {templates.map((template) => {
            const finalized = latestFinalized(template);
            return (
              <li key={template.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className={heading.block}>{template.name}</h2>
                    <p className="mt-0.5 text-sm text-ink-secondary">
                      {VEHICLE_TYPE_LABELS[template.vehicleType] ?? template.vehicleType} · {LANGUAGE_LABELS[template.language] ?? template.language} · modifié le {formatDateTime(template.updatedAt)}
                    </p>
                  </div>
                  <StatusPill status={template.status} labels={TEMPLATE_STATUS_LABELS} />
                </div>

                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[34rem] text-left text-sm">
                    <caption className="sr-only">Versions du modèle {template.name}</caption>
                    <thead>
                      <tr className="text-xs uppercase tracking-[0.08em] text-slate-500">
                        <th scope="col" className="py-1.5 pr-3 font-semibold">Version</th>
                        <th scope="col" className="py-1.5 pr-3 font-semibold">Document</th>
                        <th scope="col" className="py-1.5 pr-3 font-semibold">État</th>
                        <th scope="col" className="py-1.5 text-right font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...template.versions].sort((a, b) => b.versionNumber - a.versionNumber).map((version) => (
                        <tr key={version.id} className="border-t border-slate-100 align-top">
                          <td className="py-2 pr-3 font-semibold text-ink">v{version.versionNumber}</td>
                          <td className="py-2 pr-3 text-ink-secondary">
                            {FORMAT_SHORT[version.fileFormat]} · {formatBytes(version.fileSize)}
                            {version.pageCount ? ` · ${version.pageCount} p.` : ''}
                            {version.changeSummary && <span className="block text-xs">{version.changeSummary}</span>}
                          </td>
                          <td className="py-2 pr-3 text-ink">{version.isActive ? 'Active' : version.finalizedAt ? 'Finalisée' : 'Brouillon'}</td>
                          <td className="py-2 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <button type="button" className={button.ghost} onClick={() => setEditing({ template, version })}>
                                <Pencil className="h-4 w-4" aria-hidden="true" /> {version.finalizedAt || !permissions.manage ? 'Consulter' : 'Modifier'}
                              </button>
                              <button type="button" className={button.ghost} onClick={() => void downloadOriginal(template, version)} aria-label={`Télécharger l’original de la version ${version.versionNumber}`}>
                                <Download className="h-4 w-4" aria-hidden="true" />
                              </button>
                              {permissions.manage && !version.finalizedAt && (
                                <button type="button" className={button.danger} onClick={() => setPending({ kind: 'discard', template, version })}>
                                  Abandonner
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {permissions.manage && template.status !== 'ARCHIVED' && (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                    <button type="button" className={button.secondary} onClick={() => setWizard({ existing: { templateId: template.id, name: template.name } })}>
                      <FilePlus2 className="h-4 w-4" aria-hidden="true" /> Nouvelle version
                    </button>
                    {finalized && template.activeVersionId !== finalized.id && template.status !== 'ACTIVE' && (
                      <button
                        type="button"
                        className={button.primary}
                        disabled={busy}
                        onClick={() => void act(template, { action: 'activate', versionId: finalized.id }, `Modèle « ${template.name} » activé.`)}
                      >
                        Activer la v{finalized.versionNumber}
                      </button>
                    )}
                    {template.status === 'ACTIVE' && (
                      <button type="button" className={button.secondary} disabled={busy} onClick={() => setPending({ kind: 'deactivate', template })}>
                        Désactiver
                      </button>
                    )}
                    <button type="button" className={button.danger} disabled={busy} onClick={() => setPending({ kind: 'archive', template })}>
                      Archiver
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {wizard && (
        <TemplateWizard
          agencyId={agencyId}
          existing={wizard.existing}
          onClose={() => {
            setWizard(null);
            void load();
          }}
          onChanged={() => void load()}
        />
      )}

      {editing && (
        <Modal title={`${editing.template.name} — version ${editing.version.versionNumber}`} onClose={() => setEditing(null)} wide>
          <VersionEditor
            agencyId={agencyId}
            templateId={editing.template.id}
            versionId={editing.version.id}
            templateName={editing.template.name}
            canManage={permissions.manage}
            onClose={() => setEditing(null)}
            onChanged={() => void load()}
          />
        </Modal>
      )}

      {pending && (
        <ConfirmDialog
          title={pending.kind === 'archive' ? 'Archiver ce modèle ?' : pending.kind === 'deactivate' ? 'Désactiver ce modèle ?' : 'Abandonner ce brouillon ?'}
          message={
            pending.kind === 'archive'
              ? 'Le modèle ne sera plus proposé pour de nouveaux contrats. Les contrats déjà générés et leurs documents sont conservés.'
              : pending.kind === 'deactivate'
                ? 'Aucun modèle ne sera actif pour ce type de véhicule et cette langue tant que vous n’en activez pas un autre.'
                : 'Ce brouillon et son document importé seront supprimés. Les versions finalisées ne sont pas concernées.'
          }
          confirmLabel={pending.kind === 'archive' ? 'Archiver' : pending.kind === 'deactivate' ? 'Désactiver' : 'Abandonner le brouillon'}
          destructive={pending.kind !== 'deactivate'}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const current = pending;
            void (async () => {
              const ok =
                current.kind === 'archive'
                  ? await act(current.template, { action: 'archive' }, 'Modèle archivé.')
                  : current.kind === 'deactivate'
                    ? await act(current.template, { action: 'deactivate' }, 'Modèle désactivé.')
                    : await act(current.template, { action: 'discard_draft', versionId: current.version!.id }, 'Brouillon abandonné.');
              if (ok) setPending(null);
              else setPending(null);
            })();
          }}
        />
      )}
    </div>
  );
}
