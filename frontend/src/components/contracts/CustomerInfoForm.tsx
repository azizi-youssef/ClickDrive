'use client';

import { useId, useState, type FormEvent } from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { CUSTOMER_INFO_COPY } from '@/lib/contracts/customer-info-copy';
import type { CustomerInfoRequest } from '@/lib/contracts/customer-info.service';
import { cn } from '@/lib/utils';
import { input as inputClass } from '@/lib/design/tokens';

/**
 * Saisie, par le client, des informations que le contrat de sa réservation exige et qui manquent encore.
 * Page sans compte : l'accès est le lien signé reçu par e-mail. Seuls les champs demandés sont affichés (jamais une valeur déjà enregistrée),
 * dans la langue de la réservation (français, anglais, arabe avec lecture droite-à-gauche).
 */

type Props = {
  initial: CustomerInfoRequest;
  /** Paramètres du lien signé, renvoyés avec chaque envoi pour que le serveur revérifie l'accès */
  exp: string;
  sig: string;
};

type SubmitResponse =
  | { success: true; data: { request: CustomerInfoRequest } }
  | { success: false; error?: string; code?: string; details?: { errors?: Record<string, string> } };

export function CustomerInfoForm({ initial, exp, sig }: Props) {
  const copy = CUSTOMER_INFO_COPY[initial.locale];
  const formId = useId();
  const [request, setRequest] = useState(initial);
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const rtl = initial.locale === 'ar';
  const done = request.closed && saved;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBanner(null);
    // Un champ laissé vide n'est pas envoyé : le client peut compléter en plusieurs fois
    const payload = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ''));
    const nextErrors: Record<string, string> = {};
    if (Object.keys(payload).length === 0) {
      for (const field of request.fields) nextErrors[field.path] = copy.errors.REQUIRED;
      setErrors(nextErrors);
      setBanner(copy.errorSummary);
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(`/api/contracts/customer-info/${encodeURIComponent(request.reference)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exp, sig, values: payload }),
      });
      const json = (await response.json().catch(() => null)) as SubmitResponse | null;
      if (json && json.success) {
        setRequest(json.data.request);
        setValues({});
        setErrors({});
        setSaved(true);
        return;
      }
      const detailed = json && !json.success ? json.details?.errors : undefined;
      if (detailed) {
        const mapped: Record<string, string> = {};
        for (const [path, code] of Object.entries(detailed)) {
          mapped[path] = code === 'NOT_REQUESTED' ? copy.notRequested : (copy.errors as Record<string, string>)[code] ?? copy.errors.INVALID;
        }
        setErrors(mapped);
        setBanner(copy.errorSummary);
      } else if (response.status === 403) {
        setBanner(copy.invalidText);
      } else {
        setBanner(copy.networkError);
      }
    } catch {
      setBanner(copy.networkError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section lang={initial.locale} dir={rtl ? 'rtl' : 'ltr'} aria-labelledby={`${formId}-title`}>
      <p className="text-xs font-semibold text-slate-500">
        {request.agencyName} · {copy.reference} {request.reference}
      </p>

      {done || request.closed ? (
        <div className="mt-4" role="status">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 flex-none text-success" aria-hidden="true" />
            <div>
              <h1 id={`${formId}-title`} className="text-xl font-extrabold text-ink">
                {saved ? copy.successTitle : copy.closedTitle}
              </h1>
              <p className="mt-2 text-sm leading-6 text-slate-600">{saved ? copy.successText : copy.closedText}</p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <h1 id={`${formId}-title`} className="mt-3 text-xl font-extrabold text-ink">
            {copy.title}
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">{saved ? copy.partialText : copy.intro}</p>
          {saved && (
            <p role="status" className="mt-3 rounded-xl border border-success-line bg-success-soft px-3 py-2 text-sm font-semibold text-success">
              {copy.partialTitle}
            </p>
          )}

          {banner && (
            <p role="alert" className="mt-4 rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
              {banner}
            </p>
          )}

          <form onSubmit={onSubmit} noValidate className="mt-5 space-y-4">
            {request.fields.map((field) => {
              const id = `${formId}-${field.path.replace(/\./g, '-')}`;
              const error = errors[field.path];
              return (
                <div key={field.path}>
                  <label htmlFor={id} className="block text-sm font-bold text-ink">
                    {field.label}
                  </label>
                  {field.hint && (
                    <p id={`${id}-hint`} className="mt-0.5 text-xs text-slate-500">
                      {field.hint}
                    </p>
                  )}
                  <input
                    id={id}
                    name={field.path}
                    type={field.kind === 'date' ? 'date' : 'text'}
                    inputMode={field.kind === 'date' ? undefined : 'text'}
                    autoComplete={field.autoComplete ?? 'off'}
                    maxLength={field.kind === 'date' ? undefined : field.maxLength}
                    value={values[field.path] ?? ''}
                    onChange={(event) => setValues((current) => ({ ...current, [field.path]: event.target.value }))}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={[field.hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined}
                    className={cn(inputClass, 'mt-1.5 min-h-12 text-base sm:text-sm', error && 'border-danger focus:border-danger')}
                  />
                  {error && (
                    <p id={`${id}-error`} className="mt-1 text-xs font-semibold text-danger">
                      {error}
                    </p>
                  )}
                </div>
              );
            })}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-action px-5 text-sm font-bold text-white transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitting ? copy.submitting : copy.submit}
            </button>
          </form>

          <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-slate-500">
            <ShieldCheck className="mt-0.5 h-4 w-4 flex-none text-slate-400" aria-hidden="true" />
            {copy.privacy}
          </p>
        </>
      )}
    </section>
  );
}
