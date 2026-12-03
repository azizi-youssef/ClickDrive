'use client';

import { useMemo, useState } from 'react';
import { Check, Copy, MapPin, Plus, Trash2 } from 'lucide-react';
import type { FieldDefinition, FormatRule } from '@/lib/contracts/fields';
import { suggestFieldPath } from '@/lib/contracts/field-aliases';
import { cn } from '@/lib/utils';
import { button, input } from '@/lib/design/tokens';

export type EditableMapping = {
  fieldKey: string;
  sourcePath: string;
  mappingType: 'PLACEHOLDER' | 'ACROFORM_FIELD' | 'OVERLAY';
  required: boolean;
  format: FormatRule | null;
  target: Record<string, unknown>;
};

export type FileFormat = 'DOCX' | 'PDF_ACROFORM' | 'PDF_OVERLAY';

const GROUP_LABELS: Record<string, string> = { agency: 'Agence', customer: 'Client', vehicle: 'Véhicule', booking: 'Location' };
const FORMAT_LABELS: Record<string, string> = {
  text: 'Texte tel quel',
  upper: 'Majuscules',
  date_numeric: '31/12/2027',
  date_long: '31 décembre 2027',
  currency: 'Montant (1 250,00 MAD)',
  number: 'Nombre',
  days: 'Nombre de jours',
};
const DEFAULT_OVERLAY = { page: 1, x: 60, y: 120, width: 200, height: 18, fontSize: 10, align: 'left', maxLines: 1, overflow: 'error', rtl: false };
const A4 = { width: 595, height: 842 };

const typeFor = (format: FileFormat): EditableMapping['mappingType'] =>
  format === 'DOCX' ? 'PLACEHOLDER' : format === 'PDF_ACROFORM' ? 'ACROFORM_FIELD' : 'OVERLAY';

const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/**
 * Éditeur de correspondances en deux panneaux : à gauche les champs ClickDrive disponibles (liste blanche fournie par le serveur),
 * à droite les champs du modèle. Un DOCX utilise des variables {{nom}} ; un PDF à champs relie un champ du formulaire ;
 * un PDF ordinaire reçoit le texte à une position (en points depuis le coin supérieur gauche de la page, A4 ≈ 595 × 842).
 */
export function MappingEditor({
  fileFormat,
  fields,
  formats,
  mappings,
  onChange,
  detectedPlaceholders = [],
  detectedFormFields = [],
  extraVariables = [],
  readOnly = false,
}: {
  /** Variables signalées par la finalisation (modèle déjà ouvert : l'analyse du dépôt n'est plus disponible) */
  extraVariables?: readonly string[];
  fileFormat: FileFormat;
  fields: readonly FieldDefinition[];
  formats: Record<string, readonly FormatRule[]>;
  mappings: EditableMapping[];
  onChange: (next: EditableMapping[]) => void;
  detectedPlaceholders?: readonly string[];
  detectedFormFields?: readonly string[];
  readOnly?: boolean;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  /** Copie `{{chemin}}` pour le coller dans Word ; sans accès au presse-papiers, la variable est affichée à côté du bouton */
  async function copyVariable(path: string) {
    const variable = `{{${path}}}`;
    try {
      await navigator.clipboard.writeText(variable);
      setCopied(path);
      window.setTimeout(() => setCopied((current) => (current === path ? null : current)), 2000);
    } catch {
      setCopied(`!${path}`);
    }
  }
  const byPath = useMemo(() => new Map(fields.map((field) => [field.path, field])), [fields]);
  const mappingType = typeFor(fileFormat);

  const grouped = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const groups = new Map<string, FieldDefinition[]>();
    for (const field of fields) {
      if (term && !field.label.toLowerCase().includes(term) && !field.path.toLowerCase().includes(term)) continue;
      groups.set(field.group, [...(groups.get(field.group) ?? []), field]);
    }
    return [...groups.entries()];
  }, [fields, filter]);

  function add(field: FieldDefinition) {
    const used = new Set(mappings.map((mapping) => mapping.fieldKey));
    let key = field.path;
    for (let n = 2; used.has(key); n += 1) key = `${field.path}.${n}`;
    const next: EditableMapping = {
      fieldKey: fileFormat === 'PDF_ACROFORM' ? '' : key,
      sourcePath: field.path,
      mappingType,
      required: false,
      format: formats[field.type]?.[0] ?? null,
      target: fileFormat === 'PDF_OVERLAY' ? { ...DEFAULT_OVERLAY } : {},
    };
    onChange([...mappings, next]);
    setSelected(mappings.length);
  }

  const patch = (index: number, change: Partial<EditableMapping>) =>
    onChange(mappings.map((mapping, position) => (position === index ? { ...mapping, ...change } : mapping)));
  const patchTarget = (index: number, change: Record<string, unknown>) =>
    patch(index, { target: { ...mappings[index].target, ...change } });
  const remove = (index: number) => {
    onChange(mappings.filter((_, position) => position !== index));
    setSelected(null);
  };

  // Variables du document que ni la liste blanche ni une correspondance ne couvrent : à associer ou à retirer du document
  const unresolved = useMemo(() => {
    if (fileFormat !== 'DOCX') return [];
    const mapped = new Set(mappings.map((mapping) => mapping.fieldKey));
    return [...new Set([...detectedPlaceholders, ...extraVariables])].filter(
      // « {{...}} » (texte d'exemple resté dans le document) n'est pas associable : il doit être retiré du document
      (name) => /^[A-Za-z0-9_.-]{1,80}$/.test(name) && /[A-Za-z0-9]/.test(name) &&!byPath.has(name) && !mapped.has(name)
    );
  }, [fileFormat, mappings, detectedPlaceholders, extraVariables, byPath]);
  const [choices, setChoices] = useState<Record<string, string>>({});

  function associate(variable: string, sourcePath: string) {
    const def = byPath.get(sourcePath);
    if (!def) return;
    onChange([
      ...mappings,
      { fieldKey: variable, sourcePath, mappingType: 'PLACEHOLDER', required: false, format: formats[def.type]?.[0] ?? null, target: {} },
    ]);
  }

  // Variables qui ont un équivalent connu (ou un champ déjà choisi) : associables en une fois, sur confirmation de l'agence
  const suggested = unresolved
    .map((variable) => ({ variable, sourcePath: choices[variable] ?? suggestFieldPath(variable) ?? '' }))
    .filter((entry) => byPath.has(entry.sourcePath));

  function associateAll() {
    const added: EditableMapping[] = suggested.map(({ variable, sourcePath }) => ({
      fieldKey: variable,
      sourcePath,
      mappingType: 'PLACEHOLDER',
      required: false,
      format: formats[byPath.get(sourcePath)!.type]?.[0] ?? null,
      target: {},
    }));
    onChange([...mappings, ...added]);
  }

  const overlayPage = selected !== null && mappings[selected]?.mappingType === 'OVERLAY' ? num(mappings[selected].target.page, 1) : 1;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {unresolved.length > 0 && (
        <section aria-label="Variables du document à associer" className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3 lg:col-span-2">
          <h4 className="mb-1 text-sm font-bold text-ink">Variables du document à associer ({unresolved.length})</h4>
          <p className="mb-3 text-xs text-slate-700">
            Ces variables figurent dans votre document mais ne correspondent à aucun champ ClickDrive. Associez chacune à un champ, ou retirez-la du document
            (nouvelle version). ClickDrive n’invente jamais une donnée qu’il ne possède pas : sans équivalent, la variable doit être retirée.
          </p>
          {!readOnly && suggested.length > 0 && (
            <button type="button" className={cn(button.secondary, 'mb-3')} onClick={associateAll}>
              {suggested.length > 1 ? `Associer les ${suggested.length} variables ayant un équivalent` : 'Associer la variable ayant un équivalent'}
            </button>
          )}
          <ul className="space-y-2">
            {unresolved.map((variable) => {
              const suggestion = suggestFieldPath(variable);
              const chosen = choices[variable] ?? suggestion ?? '';
              return (
                <li key={variable} className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-white px-2 py-1 text-xs text-ink">{`{{${variable}}}`}</code>
                  <select
                    aria-label={`Champ ClickDrive pour ${variable}`}
                    className={cn(input, 'min-w-56 flex-1')}
                    value={chosen}
                    disabled={readOnly}
                    onChange={(event) => setChoices((current) => ({ ...current, [variable]: event.target.value }))}
                  >
                    <option value="">Choisir un champ…</option>
                    {fields.map((field) => (
                      <option key={field.path} value={field.path}>
                        {GROUP_LABELS[field.group] ?? field.group} — {field.label}
                      </option>
                    ))}
                  </select>
                  {!readOnly && (
                    <button type="button" className={button.secondary} disabled={!chosen} onClick={() => associate(variable, chosen)} aria-label={`Associer ${variable}`}>
                      Associer
                    </button>
                  )}
                  {suggestion && <span className="text-xs text-slate-600">Suggestion : {byPath.get(suggestion)?.label}</span>}
                  {!suggestion && <span className="text-xs text-slate-600">Aucun équivalent connu</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-label="Champs ClickDrive disponibles" className="rounded-2xl border border-slate-200 p-3">
        <h4 className="mb-2 text-sm font-bold text-ink">Champs ClickDrive</h4>
        <input
          type="search"
          className={cn(input, 'mb-3')}
          placeholder="Rechercher un champ"
          aria-label="Rechercher un champ ClickDrive"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
          {grouped.map(([group, items]) => (
            <div key={group}>
              <p className="mb-1 text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">{GROUP_LABELS[group] ?? group}</p>
              <ul className="space-y-1">
                {items.map((field) => (
                  <li key={field.path} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                    <span className="min-w-0 text-sm text-ink">
                      {field.label}
                      {field.sensitive && <span className="ml-1 text-xs text-slate-500">(donnée personnelle)</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {fileFormat === 'DOCX' && (
                        <button type="button" className={button.ghost} onClick={() => void copyVariable(field.path)} aria-label={`Copier la variable ${field.label}`}>
                          {copied === field.path ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                        </button>
                      )}
                      {copied === `!${field.path}` && <code className="text-xs text-slate-600">{`{{${field.path}}}`}</code>}
                      {!readOnly && (
                        <button type="button" className={button.ghost} onClick={() => add(field)} aria-label={`Ajouter le champ ${field.label}`}>
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {grouped.length === 0 && <p className="text-sm italic text-slate-500">Aucun champ ne correspond.</p>}
        </div>
      </section>

      <section aria-label="Champs du modèle" className="rounded-2xl border border-slate-200 p-3">
        <h4 className="mb-2 text-sm font-bold text-ink">Champs du modèle ({mappings.length})</h4>
        {fileFormat === 'DOCX' && (
          <p className="mb-3 text-xs text-slate-600">
            Copiez une variable avec le bouton <Copy className="inline h-3 w-3" aria-hidden="true" /> puis collez-la dans Word. Les variables {'{{agency.name}}'} écrites directement dans le document sont reconnues automatiquement
            {detectedPlaceholders.length > 0 ? ` (${detectedPlaceholders.length} détectée${detectedPlaceholders.length > 1 ? 's' : ''})` : ''}.
            Ajoutez ici une correspondance pour une variable portant un autre nom.
          </p>
        )}
        {mappings.length === 0 ? (
          <p className="text-sm italic text-slate-500">Aucun champ configuré. Ajoutez des champs depuis la liste de gauche.</p>
        ) : (
          <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {mappings.map((mapping, index) => {
              const def = byPath.get(mapping.sourcePath);
              const allowed = def ? formats[def.type] ?? [] : [];
              const open = selected === index;
              return (
                <li key={`${mapping.fieldKey}-${index}`} className={cn('rounded-xl border p-2', open ? 'border-ink' : 'border-slate-200')}>
                  <div className="flex items-center justify-between gap-2">
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelected(open ? null : index)} aria-expanded={open}>
                      <span className="block truncate text-sm font-semibold text-ink">{def?.label ?? mapping.sourcePath}</span>
                      <span className="block truncate text-xs text-slate-500">
                        {fileFormat === 'DOCX' ? `{{${mapping.fieldKey}}}` : fileFormat === 'PDF_ACROFORM' ? mapping.fieldKey || 'Champ du formulaire à choisir' : `Page ${num(mapping.target.page, 1)}`}
                        {mapping.required ? ' · obligatoire' : ''}
                      </span>
                    </button>
                    {!readOnly && (
                      <button type="button" className={button.ghost} onClick={() => remove(index)} aria-label={`Retirer le champ ${def?.label ?? mapping.sourcePath}`}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {open && (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      {fileFormat === 'DOCX' && (
                        <label className="text-xs font-semibold text-ink">
                          Variable dans le document
                          <input
                            className={cn(input, 'mt-1')}
                            list="detected-placeholders"
                            value={mapping.fieldKey}
                            disabled={readOnly}
                            onChange={(event) => patch(index, { fieldKey: event.target.value.trim() })}
                          />
                        </label>
                      )}
                      {fileFormat === 'PDF_ACROFORM' && (
                        <label className="text-xs font-semibold text-ink">
                          Champ du formulaire PDF
                          <input
                            className={cn(input, 'mt-1')}
                            list="detected-form-fields"
                            value={String(mapping.target.fieldName ?? '')}
                            disabled={readOnly}
                            onChange={(event) => patch(index, { fieldKey: event.target.value, target: { fieldName: event.target.value } })}
                          />
                        </label>
                      )}
                      <label className="text-xs font-semibold text-ink">
                        Format d’écriture
                        <select
                          className={cn(input, 'mt-1')}
                          value={mapping.format ?? ''}
                          disabled={readOnly}
                          onChange={(event) => patch(index, { format: (event.target.value || null) as FormatRule | null })}
                        >
                          {allowed.map((format) => (
                            <option key={format} value={format}>
                              {FORMAT_LABELS[format] ?? format}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex items-center gap-2 text-xs font-semibold text-ink sm:col-span-2">
                        <input type="checkbox" checked={mapping.required} disabled={readOnly} onChange={(event) => patch(index, { required: event.target.checked })} />
                        Obligatoire : bloque la génération si la valeur manque
                      </label>

                      {fileFormat === 'PDF_OVERLAY' && (
                        <fieldset className="grid grid-cols-2 gap-2 sm:col-span-2 sm:grid-cols-4" disabled={readOnly}>
                          <legend className="mb-1 text-xs font-semibold text-ink">Position (points, depuis le coin supérieur gauche)</legend>
                          {(
                            [
                              ['page', 'Page', 1],
                              ['x', 'X', 0],
                              ['y', 'Y', 0],
                              ['width', 'Largeur', 4],
                              ['height', 'Hauteur', 4],
                              ['fontSize', 'Police', 6],
                              ['maxLines', 'Lignes max.', 1],
                            ] as const
                          ).map(([name, label, min]) => (
                            <label key={name} className="text-xs text-slate-600">
                              {label}
                              <input
                                type="number"
                                min={min}
                                className={cn(input, 'mt-1')}
                                value={num(mapping.target[name], DEFAULT_OVERLAY[name] as number)}
                                onChange={(event) => patchTarget(index, { [name]: Number(event.target.value) })}
                              />
                            </label>
                          ))}
                          <label className="text-xs text-slate-600">
                            Alignement
                            <select className={cn(input, 'mt-1')} value={String(mapping.target.align ?? 'left')} onChange={(event) => patchTarget(index, { align: event.target.value })}>
                              <option value="left">Gauche</option>
                              <option value="center">Centré</option>
                              <option value="right">Droite</option>
                            </select>
                          </label>
                          <label className="text-xs text-slate-600 sm:col-span-2">
                            Si le texte déborde
                            <select className={cn(input, 'mt-1')} value={String(mapping.target.overflow ?? 'error')} onChange={(event) => patchTarget(index, { overflow: event.target.value })}>
                              <option value="error">Signaler une erreur</option>
                              <option value="shrink">Réduire la police</option>
                              <option value="truncate">Couper avec « … »</option>
                            </select>
                          </label>
                        </fieldset>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {fileFormat === 'PDF_OVERLAY' && mappings.some((mapping) => mapping.mappingType === 'OVERLAY') && (
          <figure className="mt-4">
            <figcaption className="mb-1 flex items-center gap-1 text-xs font-semibold text-ink">
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> Emplacements sur la page {overlayPage}
            </figcaption>
            <svg viewBox={`0 0 ${A4.width} ${A4.height}`} className="mx-auto h-56 rounded-lg border border-slate-200 bg-white" role="img" aria-label={`Emplacements des champs sur la page ${overlayPage}`}>
              {mappings.map((mapping, index) =>
                mapping.mappingType === 'OVERLAY' && num(mapping.target.page, 1) === overlayPage ? (
                  <rect
                    key={index}
                    x={num(mapping.target.x, 0)}
                    y={num(mapping.target.y, 0)}
                    width={num(mapping.target.width, 10)}
                    height={num(mapping.target.height, 10)}
                    className={index === selected ? 'fill-red-200 stroke-red-600' : 'fill-slate-200 stroke-slate-500'}
                    strokeWidth={2}
                  />
                ) : null
              )}
            </svg>
          </figure>
        )}
      </section>

      <datalist id="detected-placeholders">
        {detectedPlaceholders.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="detected-form-fields">
        {detectedFormFields.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </div>
  );
}
