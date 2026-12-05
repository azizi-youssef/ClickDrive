'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Eye, FileSignature, FileText, Loader2, Mail, Printer, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { Modal } from '@/components/agency/shell/Dialog';
import { cn } from '@/lib/utils';
import { button, heading, input } from '@/lib/design/tokens';
import { PdfViewerFrame } from './PdfViewerFrame';
import {
  CONTRACT_STATUS_LABELS,
  EVENT_LABELS,
  callApi,
  contractsBase,
  formatDateTime,
  jsonInit,
  type ContractPermissions,
} from './contracts-client';

type ContractSummary = {
  id: string;
  reference: string;
  status: string;
  missingFields: string[];
  generationCount: number;
  generatedAt: string | null;
  signedAt: string | null;
  lastErrorCode: string | null;
};
type ContractEvent = { id: string; type: string; from: string | null; to: string | null; metadata: Record<string, unknown>; at: string };
type ContractDetail = ContractSummary & { template: { name: string; vehicleType: string; language: string } | null; events: ContractEvent[] };
type MissingField = { fieldKey: string; label: string; required?: boolean };

const TONE: Record<string, string> = {
  neutral: 'bg-slate-100 text-slate-700',
  info: 'bg-blue-50 text-blue-800',
  warning: 'bg-amber-50 text-amber-900',
  success: 'bg-emerald-50 text-emerald-800',
  danger: 'bg-red-50 text-red-800',
};

export function StatusPill({ status, labels = CONTRACT_STATUS_LABELS }: { status: string; labels?: typeof CONTRACT_STATUS_LABELS }) {
  const entry = labels[status] ?? { label: status, tone: 'neutral' as const };
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold', TONE[entry.tone])}>{entry.label}</span>;
}

type Viewer = { kind: 'generated' | 'signed'; autoPrint?: boolean } | null;

/**
 * Contrat d'une réservation : état, aperçu, génération, relecture, signature physique, annulation, historique.
 * Les boutons suivent les droits de la session, mais seule la base décide : chaque action est revérifiée côté serveur.
 */
export function BookingContractCard({
  agencyId,
  bookingId,
  bookingStatus,
  permissions,
}: {
  agencyId: string;
  bookingId: string;
  bookingStatus: string;
  permissions: ContractPermissions;
}) {
  const base = contractsBase(agencyId);
  const [contract, setContract] = useState<ContractDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [missing, setMissing] = useState<MissingField[] | null>(null);
  const [viewer, setViewer] = useState<Viewer>(null);
  const [signing, setSigning] = useState(false);
  const [voiding, setVoiding] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const list = await callApi<ContractSummary[]>(`${base}?bookingId=${encodeURIComponent(bookingId)}`);
    if (!list.ok) {
      setError(list.message);
      setLoading(false);
      return;
    }
    // Un contrat annulé ne bloque pas la création d'un nouveau : on affiche le plus récent non annulé, sinon le plus récent
    const current = list.data.find((item) => item.status !== 'VOIDED') ?? list.data[0] ?? null;
    if (!current) {
      setContract(null);
      setLoading(false);
      return;
    }
    const detail = await callApi<ContractDetail>(`${base}/${current.id}`);
    if (detail.ok) setContract(detail.data);
    else setError(detail.message);
    setLoading(false);
  }, [base, bookingId]);

  useEffect(() => {
    queueMicrotask(() => {
      setLoading(true);
      setContract(null);
      setMissing(null);
      void load();
    });
  }, [load]);

  async function run(label: string, request: () => ReturnType<typeof callApi>, success: string) {
    setBusy(label);
    setError(null);
    setNotice(null);
    const result = await request();
    setBusy(null);
    if (!result.ok) {
      const details = result.details as { missing?: MissingField[] } | null;
      if (details?.missing) setMissing(details.missing);
      setError(result.message);
      return false;
    }
    setNotice(success);
    await load();
    return true;
  }

  const act = (action: string) => callApi(`${base}/${contract!.id}/actions`, jsonInit('POST', { action }));

  async function createContract() {
    await run('create', () => callApi(base, jsonInit('POST', { bookingId })), 'Contrat créé.');
  }

  async function evaluate() {
    setBusy('evaluate');
    setError(null);
    setNotice(null);
    const result = await callApi<{ ready: boolean; missing: MissingField[]; vehicleTypeMatches: boolean }>(`${base}/${contract!.id}/actions`, jsonInit('POST', { action: 'evaluate' }));
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setMissing(result.data.missing);
    if (!result.data.vehicleTypeMatches) setError('Le modèle du contrat ne correspond pas au type du véhicule réservé.');
    else setNotice(result.data.ready ? 'Toutes les informations nécessaires sont disponibles.' : null);
    await load();
  }

  if (loading) {
    return (
      <section aria-busy="true" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <p className="flex items-center gap-2 text-sm text-ink-secondary">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Chargement du contrat…
        </p>
      </section>
    );
  }

  const status = contract?.status ?? null;
  const hasDocument = Boolean(contract?.generatedAt);
  const editable = status !== null && !['SIGNED', 'ARCHIVED', 'VOIDED'].includes(status);
  const bookingEligible = ['APPROVED', 'CONFIRMED', 'READY_FOR_PICKUP', 'ACTIVE'].includes(bookingStatus);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs" aria-labelledby={`contract-title-${bookingId}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id={`contract-title-${bookingId}`} className={cn('flex items-center gap-2', heading.sub)}>
          <FileSignature className="h-4 w-4 text-slate-400" aria-hidden="true" />
          <span>Contrat de location</span>
        </h3>
        {status && <StatusPill status={status} />}
      </div>

      {error && (
        <p role="alert" className="mb-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3 flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </p>
      )}

      {!contract ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-secondary">
            {bookingEligible
              ? 'Aucun contrat n’a encore été créé pour cette réservation.'
              : 'Le contrat peut être créé une fois la réservation approuvée.'}
          </p>
          {permissions.generate ? (
            <button type="button" className={button.primary} onClick={() => void createContract()} disabled={busy !== null || !bookingEligible}>
              {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileText className="h-4 w-4" aria-hidden="true" />}
              Créer le contrat
            </button>
          ) : (
            <p className="text-xs text-slate-500">Vous n’avez pas le droit de créer un contrat.</p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Référence</dt>
              <dd className="font-semibold text-ink">{contract.reference}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Modèle</dt>
              <dd className="font-semibold text-ink">{contract.template?.name ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Généré le</dt>
              <dd className="text-ink">{formatDateTime(contract.generatedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Signé le</dt>
              <dd className="text-ink">{formatDateTime(contract.signedAt)}</dd>
            </div>
          </dl>

          {contract.lastErrorCode && editable && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              La dernière génération a échoué (code {contract.lastErrorCode}). Vérifiez le modèle puis relancez la génération.
            </p>
          )}

          {(missing?.length ?? contract.missingFields.length) > 0 && editable && (
            <div className="rounded-xl bg-amber-50 px-3 py-3 text-sm text-amber-900">
              <p className="font-semibold">Informations manquantes</p>
              <ul className="mt-1 list-disc pl-5">
                {(missing ?? contract.missingFields.map((fieldKey) => ({ fieldKey, label: fieldKey }))).map((field) => (
                  <li key={field.fieldKey}>{field.label}</li>
                ))}
              </ul>
            </div>
          )}

          {status === 'SIGNED' || status === 'ARCHIVED' ? (
            <p className="flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Le contrat signé est conservé tel quel : il ne peut être ni modifié ni remplacé.</span>
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {hasDocument && permissions.read && (
              <button type="button" className={button.secondary} onClick={() => setViewer({ kind: 'generated' })}>
                <Eye className="h-4 w-4" aria-hidden="true" /> Aperçu du contrat
              </button>
            )}
            {hasDocument && permissions.read && (
              <button type="button" className={button.secondary} onClick={() => setViewer({ kind: 'generated', autoPrint: true })}>
                <Printer className="h-4 w-4" aria-hidden="true" /> Imprimer le contrat
              </button>
            )}
            {contract.signedAt && permissions.read && (
              <button type="button" className={button.secondary} onClick={() => setViewer({ kind: 'signed' })}>
                <FileSignature className="h-4 w-4" aria-hidden="true" /> Contrat signé
              </button>
            )}

            {permissions.generate && (status === 'PENDING_CUSTOMER_INFO' || status === 'READY_FOR_GENERATION') && (
              <>
                <button type="button" className={button.secondary} onClick={() => void evaluate()} disabled={busy !== null}>
                  {busy === 'evaluate' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                  Vérifier les données
                </button>
                {status === 'PENDING_CUSTOMER_INFO' && (
                  <button
                    type="button"
                    className={button.secondary}
                    onClick={() => void run('request', () => act('request_customer_info'), 'Demande envoyée au client par e-mail.')}
                    disabled={busy !== null}
                  >
                    <Mail className="h-4 w-4" aria-hidden="true" /> Demander au client
                  </button>
                )}
                <button
                  type="button"
                  className={button.primary}
                  onClick={() => void run('generate', () => act('generate'), 'Contrat généré.')}
                  disabled={busy !== null}
                >
                  {busy === 'generate' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileText className="h-4 w-4" aria-hidden="true" />}
                  Générer le contrat
                </button>
              </>
            )}

            {permissions.generate && status === 'GENERATED' && (
              <button type="button" className={button.primary} onClick={() => void run('review', () => act('mark_review'), 'Contrat en relecture.')} disabled={busy !== null}>
                Commencer la relecture
              </button>
            )}
            {permissions.generate && status === 'UNDER_REVIEW' && (
              <button
                type="button"
                className={button.primary}
                onClick={() => void run('ready', () => act('mark_ready_for_signature'), 'Contrat prêt pour la signature.')}
                disabled={busy !== null}
              >
                Marquer prêt pour la signature
              </button>
            )}
            {permissions.generate && (status === 'GENERATED' || status === 'UNDER_REVIEW' || status === 'READY_FOR_SIGNATURE') && (
              <button
                type="button"
                className={button.secondary}
                onClick={() => void run('regenerate', () => act('regenerate'), 'Contrat regénéré : relisez-le avant la signature.')}
                disabled={busy !== null}
              >
                {busy === 'regenerate' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                Regénérer
              </button>
            )}

            {permissions.sign && status === 'READY_FOR_SIGNATURE' && (
              <button type="button" className={button.primary} onClick={() => setSigning(true)} disabled={busy !== null}>
                <Upload className="h-4 w-4" aria-hidden="true" /> Déposer le contrat signé
              </button>
            )}
            {permissions.archive && status === 'SIGNED' && (
              <button type="button" className={button.secondary} onClick={() => void run('archive', () => callApi(`${base}/${contract.id}/lifecycle`, jsonInit('POST', { action: 'archive' })), 'Contrat archivé.')} disabled={busy !== null}>
                Archiver
              </button>
            )}
            {permissions.archive && status !== 'ARCHIVED' && status !== 'VOIDED' && (
              <button type="button" className={button.danger} onClick={() => setVoiding(true)} disabled={busy !== null}>
                Annuler le contrat
              </button>
            )}
            {status === 'VOIDED' && permissions.generate && (
              <button type="button" className={button.primary} onClick={() => void createContract()} disabled={busy !== null}>
                Créer un nouveau contrat
              </button>
            )}
          </div>

          {status === 'READY_FOR_SIGNATURE' && (
            <p className="text-xs text-slate-500">
              La signature est physique : imprimez le contrat, faites-le signer à la remise du véhicule, puis déposez le scan signé. Rien n’est
              marqué « signé » sans cette confirmation.
            </p>
          )}

          <div>
            <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Historique du contrat
            </h4>
            {contract.events.length === 0 ? (
              <p className="text-sm italic text-slate-500">Aucun événement.</p>
            ) : (
              <ol className="space-y-1.5 text-xs">
                {[...contract.events].reverse().map((event) => (
                  <li key={event.id} className="flex justify-between gap-3">
                    <span className="text-ink">
                      {EVENT_LABELS[event.type] ?? event.type.replace(/_/g, ' ').toLowerCase()}
                      {event.type === 'CONTRACT_VOIDED' && typeof event.metadata.reason === 'string' ? ` — ${event.metadata.reason}` : ''}
                    </span>
                    <time className="shrink-0 text-slate-500" dateTime={event.at}>
                      {formatDateTime(event.at)}
                    </time>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {viewer && contract && (
        <Modal title={viewer.kind === 'signed' ? `Contrat signé ${contract.reference}` : `Contrat ${contract.reference}`} onClose={() => setViewer(null)} wide>
          <PdfViewerFrame
            src={`${base}/${contract.id}/document?kind=${viewer.kind}`}
            title={`Document du contrat ${contract.reference}`}
            downloadHref={`${base}/${contract.id}/document?kind=${viewer.kind}&download=1`}
            downloadName={`contrat-${contract.reference}.pdf`}
            autoPrint={viewer.autoPrint}
          />
        </Modal>
      )}

      {signing && contract && (
        <SignedUploadDialog
          endpoint={`${base}/${contract.id}/signed`}
          reference={contract.reference}
          onClose={() => setSigning(false)}
          onDone={async () => {
            setSigning(false);
            setNotice('Signature confirmée : le contrat signé est conservé.');
            await load();
          }}
        />
      )}

      {voiding && contract && (
        <VoidDialog
          onClose={() => setVoiding(false)}
          onConfirm={async (reason) => {
            const result = await callApi(`${base}/${contract.id}/lifecycle`, jsonInit('POST', { action: 'void', reason }));
            if (!result.ok) return result.message;
            setVoiding(false);
            setNotice('Contrat annulé. Son historique est conservé.');
            await load();
            return null;
          }}
        />
      )}
    </section>
  );
}

function SignedUploadDialog({ endpoint, reference, onClose, onDone }: { endpoint: string; reference: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!file || !confirmed) return;
    setSubmitting(true);
    setError(null);
    const form = new FormData();
    form.set('file', file);
    form.set('confirmed', 'true');
    const result = await callApi(endpoint, { method: 'POST', body: form });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    await onDone();
  }

  return (
    <Modal
      title="Déposer le contrat signé"
      description={`Contrat ${reference} — signature physique`}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={button.secondary} onClick={onClose} disabled={submitting}>
            Annuler
          </button>
          <button type="button" className={button.primary} onClick={() => void submit()} disabled={!file || !confirmed || submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Confirmer la signature
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="signed-file" className="mb-1 block text-sm font-semibold text-ink">
            Scan du contrat signé (PDF, 4 Mo maximum)
          </label>
          <input id="signed-file" type="file" accept="application/pdf,.pdf" className={input} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </div>
        <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm text-ink">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          <span>Je confirme que ce document est bien le contrat signé par le locataire. Une fois confirmé, il ne pourra plus être remplacé.</span>
        </label>
        {error && (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function VoidDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (reason: string) => Promise<string | null> }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSubmitting(true);
    setError(null);
    const failure = await onConfirm(reason.trim());
    setSubmitting(false);
    if (failure) setError(failure);
  }

  return (
    <Modal
      title="Annuler ce contrat ?"
      description="Le contrat et son historique sont conservés ; un nouveau contrat pourra être créé."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={button.secondary} onClick={onClose} disabled={submitting}>
            Retour
          </button>
          <button type="button" className={button.danger} onClick={() => void submit()} disabled={reason.trim().length < 3 || submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Annuler le contrat
          </button>
        </div>
      }
    >
      <label htmlFor="void-reason" className="mb-1 block text-sm font-semibold text-ink">
        Motif de l’annulation (obligatoire)
      </label>
      <textarea id="void-reason" className={cn(input, 'min-h-24')} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}
    </Modal>
  );
}
