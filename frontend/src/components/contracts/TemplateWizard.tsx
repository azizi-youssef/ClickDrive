'use client';

import { useState } from 'react';
import { AlertTriangle, FileUp, Loader2 } from 'lucide-react';
import { Modal } from '@/components/agency/shell/Dialog';
import { cn } from '@/lib/utils';
import { button, input } from '@/lib/design/tokens';
import { VersionEditor } from './VersionEditor';
import { LANGUAGE_LABELS, VEHICLE_TYPE_LABELS, callApi, contractsBase, formatBytes } from './contracts-client';

type Analysis = {
  format: 'DOCX' | 'PDF_ACROFORM' | 'PDF_OVERLAY';
  pageCount: number | null;
  acroFields: Array<{ name: string; type: string }>;
  placeholders: string[];
  warnings: Array<{ code: string; message: string }>;
};
type Uploaded = { templateId: string; versionId: string; analysis: Analysis };

const MAX_BYTES = 4 * 1024 * 1024;
const FORMAT_LABELS: Record<Analysis['format'], string> = {
  DOCX: 'Document Word avec variables',
  PDF_ACROFORM: 'PDF à champs remplissables',
  PDF_OVERLAY: 'PDF ordinaire (texte positionné)',
};
const STEP_TITLES = ['Document', 'Informations', 'Analyse'] as const;

/**
 * Assistant d'import en 7 étapes : 1 document, 2 informations, 3 analyse, puis (éditeur de version) 4 champs, 5 clauses et agence,
 * 6 aperçu, 7 finalisation. Le fichier est contrôlé sur ses octets par le serveur ; l'original n'est jamais modifié.
 * Avec `existing`, l'assistant dépose une nouvelle version d'un modèle existant (les informations du modèle sont conservées).
 */
export function TemplateWizard({
  agencyId,
  existing,
  onClose,
  onChanged,
}: {
  agencyId: string;
  existing?: { templateId: string; name: string };
  onClose: () => void;
  onChanged: () => void;
}) {
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [name, setName] = useState(existing?.name ?? '');
  const [vehicleType, setVehicleType] = useState('CAR');
  const [language, setLanguage] = useState('fr');
  const [changeSummary, setChangeSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);

  function pick(selected: File | null) {
    setFile(null);
    setFileError(null);
    if (!selected) return;
    if (!/\.(docx|pdf)$/i.test(selected.name)) {
      setFileError('Format non pris en charge : importez un document Word (.docx) ou un PDF.');
      return;
    }
    if (selected.size > MAX_BYTES) {
      setFileError(`Le fichier fait ${formatBytes(selected.size)} : la taille maximale est de 4 Mo.`);
      return;
    }
    setFile(selected);
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set('file', file);
    let url = `${contractsBase(agencyId)}/templates`;
    if (existing) {
      url = `${url}/${existing.templateId}/versions`;
      if (changeSummary.trim()) form.set('changeSummary', changeSummary.trim());
    } else {
      form.set('name', name.trim());
      form.set('vehicleType', vehicleType);
      form.set('language', language);
    }
    const result = await callApi<Uploaded & { versionNumber?: number; analysis: Analysis }>(url, { method: 'POST', body: form });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const data = result.data;
    setUploaded({ templateId: existing?.templateId ?? data.templateId, versionId: data.versionId, analysis: data.analysis });
    onChanged();
    setStep(2);
  }

  const labels = existing ? ['Document', 'Analyse'] : STEP_TITLES;
  const infoValid = existing ? true : name.trim().length >= 2;

  return (
    <Modal title={existing ? `Nouvelle version de « ${existing.name} »` : 'Nouveau modèle de contrat'} description="Importez le contrat de votre agence : il est conservé tel quel, ClickDrive y ajoute seulement les données." onClose={onClose} wide>
      {!uploaded || step < 3 ? (
        <div className="space-y-4">
          <ol className="flex flex-wrap gap-2 text-xs" aria-label="Étapes">
            {(existing ? ['Document', 'Analyse'] : [...STEP_TITLES]).map((label, index) => (
              <li key={label} className={cn('rounded-full px-3 py-1.5 font-semibold', index === Math.min(step, labels.length - 1) ? 'bg-ink text-white' : 'bg-slate-100 text-slate-700')} aria-current={index === step ? 'step' : undefined}>
                {index + 1}/7 · {label}
              </li>
            ))}
          </ol>

          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          {step === 0 && (
            <div className="space-y-3">
              <label htmlFor="template-file" className="block text-sm font-semibold text-ink">
                Document du contrat (Word .docx ou PDF, 4 Mo maximum)
              </label>
              <input id="template-file" type="file" accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className={input} onChange={(event) => pick(event.target.files?.[0] ?? null)} />
              {fileError && (
                <p role="alert" className="text-sm text-red-800">
                  {fileError}
                </p>
              )}
              {file && (
                <p className="flex items-center gap-2 text-sm text-ink-secondary">
                  <FileUp className="h-4 w-4" aria-hidden="true" /> {file.name} — {formatBytes(file.size)}
                </p>
              )}
              <p className="text-xs text-slate-600">
                Les fichiers contenant des macros, un chiffrement ou du code actif sont refusés. Conseil : utilisez un PDF à champs remplissables ou un
                Word avec des variables comme {'{{customer.full_name}}'} pour un remplissage automatique.
              </p>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-ink sm:col-span-2">
                Nom du modèle
                <input className={cn(input, 'mt-1')} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label className="text-xs font-semibold text-ink">
                Type de véhicule
                <select className={cn(input, 'mt-1')} value={vehicleType} onChange={(event) => setVehicleType(event.target.value)}>
                  {Object.entries(VEHICLE_TYPE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-semibold text-ink">
                Langue du contrat
                <select className={cn(input, 'mt-1')} value={language} onChange={(event) => setLanguage(event.target.value)}>
                  {Object.entries(LANGUAGE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-slate-600 sm:col-span-2">Un seul modèle actif par type de véhicule et par langue : c’est lui qui sera choisi pour les nouveaux contrats.</p>
            </div>
          )}

          {step === 0 && existing && (
            <label className="block text-xs font-semibold text-ink">
              Résumé des changements (facultatif)
              <input className={cn(input, 'mt-1')} maxLength={500} value={changeSummary} onChange={(event) => setChangeSummary(event.target.value)} />
            </label>
          )}

          {step === 2 && uploaded && (
            <div className="space-y-3">
              <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Document contrôlé et enregistré en version brouillon.</p>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-slate-500">Type de document</dt>
                  <dd className="font-semibold text-ink">{FORMAT_LABELS[uploaded.analysis.format]}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Pages</dt>
                  <dd className="font-semibold text-ink">{uploaded.analysis.pageCount ?? '—'}</dd>
                </div>
                {uploaded.analysis.format === 'DOCX' && (
                  <div className="col-span-2">
                    <dt className="text-xs text-slate-500">Variables détectées</dt>
                    <dd className="text-ink">{uploaded.analysis.placeholders.length > 0 ? uploaded.analysis.placeholders.map((item) => `{{${item}}}`).join(', ') : 'Aucune : ajoutez les correspondances à l’étape suivante.'}</dd>
                  </div>
                )}
                {uploaded.analysis.format === 'PDF_ACROFORM' && (
                  <div className="col-span-2">
                    <dt className="text-xs text-slate-500">Champs du formulaire</dt>
                    <dd className="text-ink">{uploaded.analysis.acroFields.length} champ(s) détecté(s)</dd>
                  </div>
                )}
              </dl>
              {uploaded.analysis.warnings.length > 0 && (
                <ul className="space-y-1 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {uploaded.analysis.warnings.map((warning) => (
                    <li key={warning.code}>{warning.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex justify-between gap-2 border-t border-slate-200 pt-3">
            <button type="button" className={button.secondary} onClick={onClose}>
              {uploaded ? 'Fermer' : 'Annuler'}
            </button>
            <div className="flex gap-2">
              {step === 1 && (
                <button type="button" className={button.secondary} onClick={() => setStep(0)} disabled={busy}>
                  Précédent
                </button>
              )}
              {step === 0 && !existing && (
                <button type="button" className={button.primary} disabled={!file} onClick={() => setStep(1)}>
                  Suivant
                </button>
              )}
              {step === 0 && existing && (
                <button type="button" className={button.primary} disabled={!file || busy} onClick={() => void upload()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Importer et analyser
                </button>
              )}
              {step === 1 && !existing && (
                <button type="button" className={button.primary} disabled={!file || !infoValid || busy} onClick={() => void upload()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Importer et analyser
                </button>
              )}
              {step === 2 && (
                <button type="button" className={button.primary} onClick={() => setStep(3)}>
                  Configurer les champs
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <VersionEditor
          agencyId={agencyId}
          templateId={uploaded.templateId}
          versionId={uploaded.versionId}
          templateName={name}
          stepOffset={3}
          totalSteps={7}
          canManage
          analysis={uploaded.analysis}
          onClose={onClose}
          onChanged={onChanged}
        />
      )}
    </Modal>
  );
}
