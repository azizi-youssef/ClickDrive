'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, Loader2, Lock, Plus, Save, Trash2 } from 'lucide-react';
import type { FieldDefinition, FormatRule } from '@/lib/contracts/fields';
import { cn } from '@/lib/utils';
import { button, heading, input } from '@/lib/design/tokens';
import { MappingEditor, type EditableMapping, type FileFormat } from './MappingEditor';
import { PdfViewerFrame } from './PdfViewerFrame';
import { callApi, contractsBase, jsonInit } from './contracts-client';

type Clause = {
  title: string;
  content: string;
  enabled: boolean;
  origin: 'ORIGINAL' | 'AGENCY_ADDED';
  contentModified: boolean;
  confirmModification: boolean;
};
type Customization = Record<string, unknown> & {
  agencyInfo?: { name?: string; address?: string; phone?: string; email?: string; legalInformation?: string };
  logo?: { include: boolean };
};
type Configuration = {
  version: { id: string; fileFormat: FileFormat; pageCount: number | null; finalizedAt: string | null };
  mappings: EditableMapping[];
  clauses: Array<Clause & { modificationConfirmedAt?: string | null; position?: number }>;
  customization: Customization;
  registry: { fields: FieldDefinition[]; formats: Record<string, FormatRule[]> };
};
type PreviewField = { fieldKey: string; label: string; required: boolean; status: 'ok' | 'missing' | 'invalid'; sensitive: boolean; preview: string | null };
type PreviewSummary = { vehicleTypeMatches: boolean; fields: PreviewField[]; missingRequired: Array<{ fieldKey: string; label: string }>; ready: boolean };
type BookingOption = { id: string; booking_ref: string | null; reference: string | null; start_date: string; end_date: string; status: string; vehicle: { brand: string; model: string } | null };

export const EDITOR_STEPS = ['Champs', 'Clauses et agence', 'Aperçu', 'Finalisation'] as const;

/**
 * Édition d'une version brouillon : correspondances de champs, clauses et identité de l'agence pour ce modèle, aperçu sur une
 * réservation réelle, puis finalisation (irréversible) et activation. Une version finalisée s'affiche en lecture seule.
 */
export function VersionEditor({
  agencyId,
  templateId,
  versionId,
  templateName,
  stepOffset = 0,
  totalSteps = EDITOR_STEPS.length,
  canManage,
  analysis,
  onClose,
  onChanged,
}: {
  agencyId: string;
  templateId: string;
  versionId: string;
  templateName: string;
  /** Nombre d'étapes qui précèdent (assistant d'import : 3) */
  stepOffset?: number;
  totalSteps?: number;
  canManage: boolean;
  analysis?: { placeholders: string[]; acroFields: Array<{ name: string }> };
  onClose: () => void;
  onChanged: () => void;
}) {
  const base = `${contractsBase(agencyId)}/templates/${templateId}`;
  const [step, setStep] = useState(0);
  const [config, setConfig] = useState<Configuration | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Variables du document signalées par le serveur comme inconnues : proposées à l'association à l'étape « Champs »
  const [issueVariables, setIssueVariables] = useState<string[]>([]);
  const collectVariables = useCallback((messages: string[]) => {
    const names = messages.flatMap((message) => [...message.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1].trim()));
    if (names.length > 0) setIssueVariables((current) => [...new Set([...current, ...names])]);
  }, []);

  useEffect(() => {
    let active = true;
    void callApi<Configuration>(`${base}/versions/${versionId}/configuration`).then((result) => {
      if (!active) return;
      if (result.ok) setConfig(result.data);
      else setLoadError(result.message);
    });
    return () => {
      active = false;
    };
  }, [base, versionId]);

  const finalized = Boolean(config?.version.finalizedAt);
  const readOnly = finalized || !canManage;

  const update = (change: Partial<Configuration>) => {
    setConfig((current) => (current ? { ...current, ...change } : current));
    setDirty(true);
  };

  const save = useCallback(async (): Promise<boolean> => {
    if (!config || readOnly) return true;
    if (!dirty) return true;
    setSaving(true);
    setError(null);
    setIssues([]);
    const body = {
      mappings: config.mappings.map((mapping) => ({
        fieldKey: mapping.fieldKey,
        sourcePath: mapping.sourcePath,
        mappingType: mapping.mappingType,
        required: mapping.required,
        ...(mapping.format ? { format: mapping.format } : {}),
        ...(mapping.mappingType === 'PLACEHOLDER' ? {} : { target: mapping.target }),
      })),
      clauses: config.clauses.map((clause) => ({
        title: clause.title,
        content: clause.content,
        enabled: clause.enabled,
        origin: clause.origin,
        contentModified: clause.contentModified,
        confirmModification: clause.confirmModification || Boolean(clause.modificationConfirmedAt),
      })),
      customization: config.customization,
    };
    const result = await callApi(`${base}/versions/${versionId}/configuration`, jsonInit('PUT', body));
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      const list = (result.details as { issues?: Array<{ message: string }> } | null)?.issues;
      if (list) {
        setIssues(list.map((issue) => issue.message));
        collectVariables(list.map((issue) => issue.message));
      }
      return false;
    }
    setDirty(false);
    setNotice('Configuration enregistrée.');
    return true;
  }, [base, collectVariables, config, dirty, readOnly, versionId]);

  async function go(next: number) {
    if (next > step && !(await save())) return;
    setNotice(null);
    setStep(next);
  }

  if (loadError) {
    return (
      <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
        {loadError}
      </p>
    );
  }
  if (!config) {
    return (
      <p aria-busy="true" className="flex items-center gap-2 text-sm text-ink-secondary">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Chargement de la configuration…
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <ol className="flex flex-wrap gap-2 text-xs" aria-label="Étapes">
        {EDITOR_STEPS.map((label, index) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => void go(index)}
              aria-current={index === step ? 'step' : undefined}
              className={cn(
                'rounded-full px-3 py-1.5 font-semibold',
                index === step ? 'bg-ink text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              )}
            >
              {stepOffset + index + 1}/{totalSteps} · {label}
            </button>
          </li>
        ))}
      </ol>

      {finalized && (
        <p className="flex items-start gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Cette version est finalisée : elle ne peut plus être modifiée. Créez une nouvelle version pour la corriger.</span>
        </p>
      )}
      {!finalized && !canManage && <p className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700">Lecture seule : vous n’avez pas le droit de modifier les modèles.</p>}

      {error && (
        <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          <p className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
          {issues.length > 0 && (
            <ul className="mt-1 list-disc pl-9">
              {issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {step === 0 && (
        <MappingEditor
          fileFormat={config.version.fileFormat}
          fields={config.registry.fields}
          formats={config.registry.formats}
          mappings={config.mappings}
          onChange={(mappings) => update({ mappings })}
          detectedPlaceholders={analysis?.placeholders}
          detectedFormFields={analysis?.acroFields.map((field) => field.name)}
          extraVariables={issueVariables}
          readOnly={readOnly}
        />
      )}

      {step === 1 && <ClausesStep config={config} readOnly={readOnly} onChange={update} />}

      {step === 2 && <PreviewStep agencyId={agencyId} templateId={templateId} versionId={versionId} saveFirst={save} canGenerate />}

      {step === 3 && (
        <FinalizeStep
          base={base}
          versionId={versionId}
          finalized={finalized}
          canManage={canManage}
          saveFirst={save}
          onIssues={collectVariables}
          onFixFields={() => void go(0)}
          onChanged={() => {
            onChanged();
            // Recharge pour afficher la version figée
            void callApi<Configuration>(`${base}/versions/${versionId}/configuration`).then((result) => result.ok && setConfig(result.data));
          }}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
        <button type="button" className={button.secondary} onClick={onClose}>
          Fermer
        </button>
        <div className="flex gap-2">
          {!readOnly && (
            <button type="button" className={button.secondary} onClick={() => void save()} disabled={saving || !dirty}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              Enregistrer
            </button>
          )}
          {step > 0 && (
            <button type="button" className={button.secondary} onClick={() => void go(step - 1)}>
              Précédent
            </button>
          )}
          {step < EDITOR_STEPS.length - 1 && (
            <button type="button" className={button.primary} onClick={() => void go(step + 1)} disabled={saving}>
              Suivant
            </button>
          )}
        </div>
      </div>
      <span className="sr-only">Modèle {templateName}</span>
    </div>
  );
}

function ClausesStep({ config, readOnly, onChange }: { config: Configuration; readOnly: boolean; onChange: (change: Partial<Configuration>) => void }) {
  const agencyInfo = config.customization.agencyInfo ?? {};
  const setInfo = (key: string, value: string) =>
    onChange({ customization: { ...config.customization, agencyInfo: { ...agencyInfo, [key]: value } } });
  const setClause = (index: number, change: Partial<Clause>) =>
    onChange({ clauses: config.clauses.map((clause, position) => (position === index ? { ...clause, ...change } : clause)) });

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <fieldset className="space-y-3 rounded-2xl border border-slate-200 p-3" disabled={readOnly}>
        <legend className="px-1 text-sm font-bold text-ink">Identité de l’agence pour ce modèle</legend>
        <p className="text-xs text-slate-600">Remplace le profil de l’agence uniquement sur ce modèle. Laissez vide pour utiliser le profil.</p>
        {(
          [
            ['name', 'Nom commercial', 120],
            ['address', 'Adresse', 300],
            ['phone', 'Téléphone', 30],
            ['email', 'E-mail', 254],
          ] as const
        ).map(([key, label, max]) => (
          <label key={key} className="block text-xs font-semibold text-ink">
            {label}
            <input className={cn(input, 'mt-1')} maxLength={max} value={agencyInfo[key] ?? ''} onChange={(event) => setInfo(key, event.target.value)} />
          </label>
        ))}
        <label className="block text-xs font-semibold text-ink">
          Mentions légales (RC, ICE, patente…)
          <textarea className={cn(input, 'mt-1 min-h-20')} maxLength={1000} value={agencyInfo.legalInformation ?? ''} onChange={(event) => setInfo('legalInformation', event.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-xs font-semibold text-ink">
          <input
            type="checkbox"
            checked={config.customization.logo?.include ?? false}
            onChange={(event) => onChange({ customization: { ...config.customization, logo: { include: event.target.checked } } })}
          />
          Utiliser le logo de l’agence
        </label>
      </fieldset>

      <section aria-label="Clauses" className="rounded-2xl border border-slate-200 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-ink">Clauses ajoutées ({config.clauses.length})</h4>
          {!readOnly && (
            <button
              type="button"
              className={button.secondary}
              onClick={() =>
                onChange({
                  clauses: [...config.clauses, { title: 'Nouvelle clause', content: '', enabled: true, origin: 'AGENCY_ADDED', contentModified: false, confirmModification: false }],
                })
              }
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Ajouter
            </button>
          )}
        </div>
        <p className="mb-3 text-xs text-slate-600">
          Les clauses s’ajoutent en pages à la fin du contrat ; le document d’origine n’est jamais modifié. Utilisez des variables comme {'{{customer.full_name}}'}.
        </p>
        {config.clauses.length === 0 ? (
          <p className="text-sm italic text-slate-500">Aucune clause supplémentaire.</p>
        ) : (
          <ul className="space-y-3">
            {config.clauses.map((clause, index) => {
              const original = clause.origin === 'ORIGINAL';
              return (
                <li key={index} className="rounded-xl border border-slate-200 p-2">
                  <div className="flex items-center gap-2">
                    <input
                      aria-label={`Titre de la clause ${index + 1}`}
                      className={input}
                      maxLength={200}
                      value={clause.title}
                      disabled={readOnly || original}
                      onChange={(event) => setClause(index, { title: event.target.value })}
                    />
                    {!readOnly && (
                      <button type="button" className={button.ghost} aria-label={`Supprimer la clause ${clause.title}`} onClick={() => onChange({ clauses: config.clauses.filter((_, position) => position !== index) })}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <textarea
                    aria-label={`Texte de la clause ${index + 1}`}
                    className={cn(input, 'mt-2 min-h-24')}
                    maxLength={20000}
                    value={clause.content}
                    disabled={readOnly || original}
                    onChange={(event) => setClause(index, { content: event.target.value })}
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs text-ink">
                    <input type="checkbox" checked={clause.enabled} disabled={readOnly} onChange={(event) => setClause(index, { enabled: event.target.checked })} />
                    Incluse dans le contrat
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function PreviewStep({
  agencyId,
  templateId,
  versionId,
  saveFirst,
}: {
  agencyId: string;
  templateId: string;
  versionId: string;
  saveFirst: () => Promise<boolean>;
  canGenerate: boolean;
}) {
  const base = `${contractsBase(agencyId)}/templates/${templateId}/versions/${versionId}`;
  const [bookings, setBookings] = useState<BookingOption[] | null>(null);
  const [bookingId, setBookingId] = useState('');
  const [summary, setSummary] = useState<PreviewSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderIssues, setRenderIssues] = useState<string[]>([]);
  const [docUrl, setDocUrl] = useState<{ url: string; isPdf: boolean } | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    void callApi<{ data: BookingOption[] }>(`/api/agencies/${agencyId}/bookings?pageSize=20`).then((result) => {
      if (!active) return;
      // Cette route renvoie { data: [...] } à la racine : callApi expose alors le corps entier
      const rows = result.ok ? (Array.isArray(result.data) ? (result.data as unknown as BookingOption[]) : result.data.data ?? []) : [];
      setBookings(rows);
    });
    return () => {
      active = false;
    };
  }, [agencyId]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  async function run() {
    if (!bookingId) return;
    setBusy(true);
    setError(null);
    setRenderIssues([]);
    setSummary(null);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setDocUrl(null);
    if (!(await saveFirst())) {
      setBusy(false);
      setError('Corrigez d’abord la configuration (étape précédente).');
      return;
    }

    const fields = await callApi<PreviewSummary>(`${base}/preview`, jsonInit('POST', { bookingId }));
    if (fields.ok) setSummary(fields.data);
    else setError(fields.message);

    try {
      const response = await fetch(`${base}/render-preview`, { ...jsonInit('POST', { bookingId }), credentials: 'same-origin' });
      if (response.ok) {
        const blob = await response.blob();
        const isPdf = (response.headers.get('content-type') ?? '').includes('pdf');
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        setDocUrl({ url, isPdf });
      } else {
        const body = (await response.json().catch(() => ({}))) as { error?: string; details?: { issues?: Array<{ message: string }> } };
        setError(body.error ?? 'Aperçu indisponible.');
        setRenderIssues((body.details?.issues ?? []).map((issue) => issue.message));
      }
    } catch {
      setError('Connexion impossible. Vérifiez votre réseau puis réessayez.');
    }
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-secondary">
        Choisissez une réservation réelle de l’agence : l’aperçu montre le document tel qu’il serait généré. Rien n’est enregistré et aucun contrat n’est créé.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-64 flex-1 text-xs font-semibold text-ink">
          Réservation d’essai
          <select className={cn(input, 'mt-1')} value={bookingId} onChange={(event) => setBookingId(event.target.value)} disabled={bookings === null}>
            <option value="">{bookings === null ? 'Chargement…' : bookings.length === 0 ? 'Aucune réservation disponible' : 'Sélectionner une réservation'}</option>
            {(bookings ?? []).map((booking) => (
              <option key={booking.id} value={booking.id}>
                {booking.booking_ref ?? booking.reference ?? booking.id.slice(0, 8)} — {booking.vehicle ? `${booking.vehicle.brand} ${booking.vehicle.model}` : 'véhicule'} — {booking.start_date}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={button.primary} onClick={() => void run()} disabled={!bookingId || busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          Générer l’aperçu
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          <p>{error}</p>
          {renderIssues.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {renderIssues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {summary && (
        <section aria-label="Champs de l’aperçu" className="rounded-2xl border border-slate-200 p-3">
          <h4 className={cn('mb-2', heading.sub)}>Champs de ce modèle pour cette réservation</h4>
          {summary.missingRequired.length > 0 ? (
            <p className="mb-2 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Champs obligatoires manquants : {summary.missingRequired.map((field) => field.label).join(', ')}. Le contrat ne pourrait pas être généré tant qu’ils manquent.</span>
            </p>
          ) : summary.ready ? (
            <p className="mb-2 flex items-center gap-2 text-sm text-emerald-800">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Tous les champs obligatoires sont renseignés.
            </p>
          ) : null}
          <ul className="grid gap-1 sm:grid-cols-2">
            {summary.fields.map((field) => (
              <li key={field.fieldKey} className="flex justify-between gap-2 text-sm">
                <span className="text-ink">{field.label}</span>
                <span className={cn('shrink-0', field.status === 'ok' ? 'text-slate-600' : 'font-semibold text-amber-800')}>
                  {field.status === 'ok' ? (field.preview ?? '—') : field.status === 'invalid' ? 'Invalide' : 'Manquant'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {docUrl &&
        (docUrl.isPdf ? (
          <PdfViewerFrame src={docUrl.url} title="Aperçu du contrat" />
        ) : (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Le service de conversion PDF n’est pas configuré : l’aperçu est un document Word.{' '}
            <a className="font-semibold underline" href={docUrl.url} download="apercu-contrat.docx">
              Télécharger l’aperçu
            </a>
          </p>
        ))}
    </div>
  );
}

function FinalizeStep({
  base,
  versionId,
  finalized,
  canManage,
  saveFirst,
  onChanged,
  onIssues,
  onFixFields,
}: {
  base: string;
  versionId: string;
  finalized: boolean;
  canManage: boolean;
  saveFirst: () => Promise<boolean>;
  onChanged: () => void;
  onIssues: (messages: string[]) => void;
  onFixFields: () => void;
}) {
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(action: 'finalize' | 'activate') {
    setBusy(action);
    setError(null);
    setIssues([]);
    setNotice(null);
    if (action === 'finalize' && !(await saveFirst())) {
      setBusy(null);
      setError('Corrigez d’abord la configuration.');
      return;
    }
    const result = await callApi(`${base}/actions`, jsonInit('POST', { action, versionId }));
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      const list = (result.details as { issues?: Array<{ message: string }> } | null)?.issues;
      if (list) {
        setIssues(list.map((issue) => issue.message));
        onIssues(list.map((issue) => issue.message));
      }
      return;
    }
    setNotice(action === 'finalize' ? 'Version finalisée.' : 'Modèle activé : il sera utilisé pour les nouveaux contrats.');
    onChanged();
  }

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          <p>{error}</p>
          {issues.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
          {issues.length > 0 && (
            <p className="mt-2">
              <button type="button" className={button.secondary} onClick={onFixFields}>
                Corriger à l’étape « Champs »
              </button>
              <span className="ml-2 text-xs">Une variable sans équivalent ClickDrive doit être retirée du document (nouvelle version).</span>
            </p>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {!finalized ? (
        <>
          <p className="text-sm text-ink-secondary">
            La finalisation fige cette version : correspondances, clauses et identité ne pourront plus être modifiées, et les contrats déjà générés ne changent pas.
            Pour corriger plus tard, vous créerez une nouvelle version.
          </p>
          <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm text-ink">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
            <span>J’ai vérifié l’aperçu et je comprends que cette version ne sera plus modifiable.</span>
          </label>
          <button type="button" className={button.primary} disabled={!understood || !canManage || busy !== null} onClick={() => void act('finalize')}>
            {busy === 'finalize' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Finaliser cette version
          </button>
        </>
      ) : (
        <>
          <p className="text-sm text-ink-secondary">Cette version est finalisée. Activez-la pour qu’elle soit utilisée pour les nouveaux contrats de ce type de véhicule et cette langue.</p>
          <button type="button" className={button.primary} disabled={!canManage || busy !== null} onClick={() => void act('activate')}>
            {busy === 'activate' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Activer ce modèle
          </button>
        </>
      )}
    </div>
  );
}
