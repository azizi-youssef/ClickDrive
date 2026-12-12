'use client';

import { compressImage, planUploadBatches } from '@/lib/utils/image-compress';
import { useResetOnChange } from '@/lib/hooks/useResetOnChange';
import { useState, useRef, useId, type FormEvent } from 'react';
import { useModalDialog } from '@/lib/a11y/useModalDialog';
import Image from 'next/image';
import { X, Upload, Trash2, Star, Loader2, Check, AlertCircle, Car, Motorbike } from 'lucide-react';
import { COMMON_FEATURES_BY_TYPE, MOTORCYCLE_LICENSES, MOTORCYCLE_LICENSE_LABELS, VEHICLE_TYPE_LABELS, categoriesForType, type MotorcycleLicense, type VehicleType } from '@/lib/vehicles/kind';
import { cn } from '@/lib/utils';
import { heading } from '@/lib/design/tokens';
import { MOROCCAN_PLATE_REGEX, vehicleKindIssues, vehiclePricingIssues } from '@/lib/validations/vehicle';
import { type EditableVehicle, RECOMMENDED_PHOTOS, TYPE_DEFAULTS, inputClass, labelClass, priceInputClass } from './vehicle-form-defaults';
export type { EditableVehicle } from './vehicle-form-defaults';

const STEPS = [
  { n: 1 as const, label: 'Caractéristiques' },
  { n: 2 as const, label: 'Tarifs & Conditions' },
  { n: 3 as const, label: 'Photos & Publication' },
];

/** Problème d'une étape : message affiché et champ à mettre en évidence */
type StepIssue = { message: string; field?: string };




export function VehicleFormModal({
  agencyId,
  initialVehicle,
  initialType = 'CAR',
  onClose,
  onSuccess,
}: {
  agencyId: string;
  initialVehicle?: EditableVehicle | null;
  /** Type proposé pour un nouvel ajout (liste Voitures ou Motos d'où l'ajout est lancé) */
  initialType?: VehicleType;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Champ en cause (bordure rouge, focus) et étapes déjà ouvertes (coche ou repère « à corriger »)
  const [errorField, setErrorField] = useState<string | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<number>>(() => new Set([1]));
  const [confirmClose, setConfirmClose] = useState(false);

  const [form, setForm] = useState<EditableVehicle>(() => {
    if (initialVehicle) {
      return { ...initialVehicle };
    }
    return {
      vehicle_type: 'CAR',
      brand: '',
      model: '',
      year: new Date().getFullYear(),
      category: '',
      transmission: 'MANUAL',
      fuel: 'DIESEL',
      seats: 5,
      doors: 5,
      air_conditioning: true,
      // 0 = non renseigné (champ vide) : jamais un prix ou un kilométrage inventé publié par mégarde
      mileage: 0,
      daily_price: 0,
      deposit: 3000,
      min_rental_days: 1,
      status: 'AVAILABLE',
      published: true,
      license_plate: '',
      unit_number: '',
      images: [],
      // Aucun équipement coché d'office : l'agence coche ce que le véhicule possède réellement
      features: [],
      // Ajout lancé depuis la liste Motos : valeurs de départ d'une moto
      ...(initialType === 'MOTORCYCLE' ? { ...TYPE_DEFAULTS.MOTORCYCLE, vehicle_type: 'MOTORCYCLE' as const } : {}),
    };
  });

  useResetOnChange([initialVehicle], () => {
    if (initialVehicle) {
      setForm({ ...initialVehicle });
    }
  });

  // Saisie en cours (champs modifiés ou photos ajoutées) : fermer demande une confirmation
  const [initialSnapshot] = useState(() => JSON.stringify(form));
  const dirty = JSON.stringify(form) !== initialSnapshot;
  // Une annonce sans photo ne peut pas être publiée (sauf fiche déjà existante, qu'on ne dépublie pas en silence)
  const canPublish = form.images.length > 0 || Boolean(form.id);
  const requestClose = () => {
    if (busy || uploading) return;
    if (dirty) {
      setConfirmClose(true);
      return;
    }
    onClose();
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const dialogRef = useModalDialog<HTMLDivElement>(true, { onClose: requestClose, closeDisabled: busy || uploading });
  const isMoto = form.vehicle_type === 'MOTORCYCLE';
  const typeLabel = VEHICLE_TYPE_LABELS[form.vehicle_type];
  const categories = categoriesForType(form.vehicle_type);
  const commonFeatures = COMMON_FEATURES_BY_TYPE[form.vehicle_type];
  // Équipements du catalogue + ceux déjà enregistrés hors catalogue (ex. « Climatisation » des anciennes
  // fiches) : toujours visibles, donc retirables — avant, ils restaient cochés sans pouvoir être décochés.
  const featureOptions = [...commonFeatures, ...form.features.filter((feature) => !commonFeatures.includes(feature))];

  /** Changement voiture / moto : catégorie et caractéristiques remises aux valeurs du type choisi */
  const changeType = (type: VehicleType) => {
    if (type === form.vehicle_type) return;
    setForm((prev) => ({
      ...prev,
      ...TYPE_DEFAULTS[type],
      vehicle_type: type,
      // Les équipements propres à l'autre type n'ont plus de sens
      features: prev.features.filter((feature) => COMMON_FEATURES_BY_TYPE[type].includes(feature)),
    }));
  };

  const toggleFeature = (feat: string) => {
    setForm((prev) => {
      const exists = prev.features.includes(feat);
      return {
        ...prev,
        features: exists ? prev.features.filter((f) => f !== feat) : [...prev.features, feat],
      };
    });
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    // Même plafond que l'API de téléversement
    if (files.length > 10) {
      setError('10 photos maximum par envoi. Sélectionnez moins de fichiers.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setUploading(true);
    setError(null);

    try {
      // Les photos de téléphone dépassent la limite de 4,5 Mo par requête de la plateforme : elles sont allégées
      // (WebP, 1920 px) puis envoyées par lots successifs qui tiennent chacun dans la limite.
      const prepared = await Promise.all(Array.from(files).map((file) => compressImage(file)));
      const { batches, tooLarge } = planUploadBatches(prepared.map((file) => file.size));

      const uploaded: string[] = [];
      let failure: string | null = null;
      for (const batch of batches) {
        const formData = new FormData();
        for (const index of batch) formData.append('files', prepared[index]!);
        if (form.id) formData.append('vehicleId', form.id);
        try {
          const res = await fetch(`/api/agencies/${agencyId}/vehicles/upload`, { method: 'POST', body: formData });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.success) {
            throw new Error(data?.error || (res.status === 413 ? 'Photos trop volumineuses.' : 'Erreur lors du téléversement'));
          }
          uploaded.push(...((data.data?.urls as string[]) || []));
        } catch (err: unknown) {
          failure = (err instanceof Error ? err.message : '') || 'Échec du téléversement des images';
          break; // les lots déjà envoyés restent ajoutés ; on s'arrête au premier échec
        }
      }

      if (uploaded.length > 0) setForm((prev) => ({ ...prev, images: [...prev.images, ...uploaded] }));
      if (failure) setError(failure);
      else if (tooLarge.length > 0) {
        const names = tooLarge.map((index) => prepared[index]!.name).join(', ');
        setError(`Photo trop lourde, même après compression (4 Mo maximum) : ${names}`);
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeImage = (indexToRemove: number) => {
    setForm((prev) => ({
      ...prev,
      images: prev.images.filter((_, idx) => idx !== indexToRemove),
    }));
  };

  const makePrimaryImage = (indexToPrimary: number) => {
    setForm((prev) => {
      const target = prev.images[indexToPrimary];
      if (!target) return prev;
      const rest = prev.images.filter((_, idx) => idx !== indexToPrimary);
      return { ...prev, images: [target, ...rest] };
    });
  };

  /** Valide les champs d'une étape avant d'avancer ou de soumettre (aligné sur le schéma Zod serveur). */
  const validateStep = (targetStep: 1 | 2): StepIssue | null => {
    if (targetStep === 1) {
      if (!form.brand.trim() || !form.model.trim()) {
        return {
          message: 'La marque et le modèle sont obligatoires.',
          field: form.brand.trim() ? 'vehicle-field-2' : 'vehicle-field-1',
        };
      }
      if (form.brand.trim().length < 2) {
        return { message: 'La marque doit comporter au moins 2 caractères.', field: 'vehicle-field-1' };
      }
      const maxYear = new Date().getFullYear() + 1;
      if (!Number.isInteger(form.year) || form.year < 2000 || form.year > maxYear) {
        return { message: `L’année doit être comprise entre 2000 et ${maxYear}.`, field: 'vehicle-field-3' };
      }
      if (!form.category) {
        return {
          message: isMoto
            ? 'Choisissez la catégorie de la moto (Scooter, Roadster, Trail, Sportive ou Custom).'
            : 'Choisissez la catégorie du véhicule (Économique, SUV, Luxe…).',
          field: 'vehicle-field-4',
        };
      }
      const seatsMin = isMoto ? 1 : 2;
      const seatsMax = isMoto ? 2 : 9;
      if (!Number.isInteger(form.seats) || form.seats < seatsMin || form.seats > seatsMax) {
        return {
          message: isMoto ? 'Une moto compte 1 ou 2 places.' : 'Une voiture compte entre 2 et 9 places.',
          field: 'vehicle-field-7',
        };
      }
      if (!isMoto && (!Number.isInteger(form.doors) || form.doors < 2 || form.doors > 5)) {
        return { message: 'Une voiture compte entre 2 et 5 portes.', field: 'vehicle-field-8' };
      }
      if (isMoto && form.fuel !== 'ELECTRIC' && !form.engine_cc) {
        return { message: 'Indiquez la cylindrée de la moto (en cm³).', field: 'vehicle-engine-cc' };
      }
      if (isMoto && form.engine_cc != null && (form.engine_cc < 49 || form.engine_cc > 2500)) {
        return { message: 'La cylindrée doit être comprise entre 49 et 2 500 cm³.', field: 'vehicle-engine-cc' };
      }
      const plate = form.license_plate?.trim();
      if (plate && !MOROCCAN_PLATE_REGEX.test(plate)) {
        return { message: 'Format d’immatriculation marocaine invalide (ex: 12345-A-50).', field: 'vehicle-field-10' };
      }
      const kindIssues = vehicleKindIssues(form);
      if (kindIssues.length > 0) return { message: kindIssues[0]! };
      return null;
    }

    if (!Number.isFinite(form.daily_price) || form.daily_price < 50) {
      return { message: 'Le tarif journalier doit être d’au moins 50 DH.', field: 'vehicle-daily-price' };
    }
    if (!Number.isFinite(form.deposit) || form.deposit < 0) {
      return { message: 'La caution ne peut pas être négative.', field: 'vehicle-deposit' };
    }
    if (!Number.isInteger(form.min_rental_days) || form.min_rental_days < 1 || form.min_rental_days > 30) {
      return { message: 'La durée minimale doit être comprise entre 1 et 30 jours.', field: 'vehicle-field-11' };
    }
    const pricingIssues = vehiclePricingIssues(form);
    if (pricingIssues.length > 0) {
      const message = pricingIssues[0]!;
      return { message, field: message.includes('semaine') ? 'vehicle-field-12' : 'vehicle-field-13' };
    }
    return null;
  };

  // Champ en erreur : en rouge tant que le problème signalé persiste, puis il se rétablit de lui-même
  const liveIssue = errorField && step !== 3 ? validateStep(step) : null;
  const invalid = (id: string): true | undefined => (errorField === id && liveIssue?.field === id ? true : undefined);

  const goTo = (target: 1 | 2 | 3) => {
    setStep(target);
    setVisited((previous) => new Set(previous).add(target));
  };

  /** Étape déjà ouverte : complète (coche) ou à corriger (repère) ; l'étape en cours n'a pas de repère */
  const stepState = (target: 1 | 2 | 3): 'idle' | 'done' | 'error' => {
    if (target === step || !visited.has(target)) return 'idle';
    if (target === 3) return 'done';
    return validateStep(target) ? 'error' : 'done';
  };

  const showIssue = (issue: StepIssue, onStep: 1 | 2) => {
    setError(issue.message);
    setErrorField(issue.field ?? null);
    goTo(onStep);
    if (issue.field) {
      const id = issue.field;
      window.setTimeout(() => document.getElementById(id)?.focus(), 0);
    }
  };

  const handleNextStep = () => {
    if (step !== 1 && step !== 2) return;
    const issue = validateStep(step);
    if (issue) {
      showIssue(issue, step);
      return;
    }
    setError(null);
    setErrorField(null);
    goTo((step + 1) as 2 | 3);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (uploading) {
      setError('Veuillez patienter pendant la fin du téléversement de vos photos.');
      return;
    }

    const step1Issue = validateStep(1);
    if (step1Issue) {
      showIssue(step1Issue, 1);
      return;
    }

    // Si l'utilisateur appuie sur Entrée à l'étape 1, avancer après validation de l'étape 1
    if (step === 1) {
      setError(null);
      setErrorField(null);
      goTo(2);
      return;
    }

    const step2Issue = validateStep(2);
    if (step2Issue) {
      showIssue(step2Issue, 2);
      return;
    }

    // Si l'utilisateur appuie sur Entrée à l'étape 2, avancer après validation de l'étape 2
    if (step === 2) {
      setError(null);
      setErrorField(null);
      goTo(3);
      return;
    }

    setBusy(true);
    setError(null);
    setErrorField(null);

    try {
      const isEdit = Boolean(form.id);
      const url = isEdit
        ? `/api/agencies/${agencyId}/vehicles/${form.id}`
        : `/api/agencies/${agencyId}/vehicles`;

      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, published: form.published && canPublish }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Impossible d\'enregistrer le véhicule.');
      }

      onSuccess();
    } catch (err: unknown) {
      setError((err instanceof Error ? err.message : '') || 'Une erreur est survenue.');
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName === 'INPUT') {
      e.preventDefault();
      if (step < 3) {
        handleNextStep();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex max-h-dvh w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)] sm:rounded-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 bg-ink px-4 py-4 text-white sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-action text-white">
              {isMoto ? <Motorbike className="h-5 w-5" aria-hidden="true" /> : <Car className="h-5 w-5" aria-hidden="true" />}
            </div>
            <div>
              <h2 id={titleId} className={heading.dialog}>
                {form.id
                  ? `Modifier : ${form.brand} ${form.model}`
                  : isMoto
                    ? 'Ajouter une nouvelle moto'
                    : 'Ajouter un nouveau véhicule'}
              </h2>
              <p className="text-xs text-slate-300">
                {form.id ? 'Mettez à jour la fiche, les tarifs et les photos.' : 'Fiche, tarifs et photos en trois étapes.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Fermer"
            className="-me-2 flex h-11 w-11 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Étapes : coche si l'étape est complète, repère ambre si elle est à corriger */}
        <div className="flex shrink-0 overflow-x-auto border-b border-slate-200 bg-slate-50 px-3 pt-3 text-xs font-medium sm:px-6 sm:text-sm">
          {STEPS.map(({ n, label }) => {
            const state = stepState(n);
            return (
              <button
                key={n}
                type="button"
                onClick={() => goTo(n)}
                aria-current={step === n ? 'step' : undefined}
                className={cn(
                  'flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-2.5 pb-2.5 transition-colors sm:px-4 sm:pb-3',
                  step === n
                    ? 'border-brand font-semibold text-ink'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded-full text-xs',
                    step === n
                      ? 'bg-action text-white'
                      : state === 'done'
                        ? 'bg-emerald-600 text-white'
                        : state === 'error'
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-200 text-slate-700'
                  )}
                >
                  {state === 'done' ? <Check className="h-3 w-3" /> : state === 'error' ? '!' : n}
                </span>
                {label}
                {state === 'done' && <span className="sr-only">{' '}(complète)</span>}
                {state === 'error' && <span className="sr-only">{' '}(à corriger)</span>}
              </button>
            );
          })}
        </div>

        {/* Error Alert */}
        {error && (
          <div role="alert" id="vehicle-field-error" className="mx-4 mt-4 flex shrink-0 items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:mx-6">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* Form Body */}
        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {/* STEP 1: Specs */}
          {step === 1 && (
            <div className="space-y-4">
              <fieldset>
                <legend className={labelClass}>Type de véhicule</legend>
                {form.id ? (
                  <p className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
                    {isMoto ? <Motorbike className="h-4 w-4" aria-hidden="true" /> : <Car className="h-4 w-4" aria-hidden="true" />}
                    {typeLabel.singular}
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:max-w-sm" role="radiogroup" aria-label="Type de véhicule">
                    {(['CAR', 'MOTORCYCLE'] as const).map((type) => {
                      const active = form.vehicle_type === type;
                      const Icon = type === 'MOTORCYCLE' ? Motorbike : Car;
                      return (
                        <button
                          key={type}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => changeType(type)}
                          className={cn(
                            'flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors',
                            active
                              ? 'border-ink bg-ink text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400'
                          )}
                        >
                          <Icon className="h-4 w-4" aria-hidden="true" />
                          {VEHICLE_TYPE_LABELS[type].singular}
                        </button>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="vehicle-field-1" className={labelClass}>
                    Marque *
                  </label>
                  <input
                    id="vehicle-field-1" aria-invalid={invalid('vehicle-field-1')} aria-describedby={invalid('vehicle-field-1') ? 'vehicle-field-error' : undefined}
                    type="text"
                    required
                    placeholder={isMoto ? 'Ex: Yamaha, Honda, SYM...' : 'Ex: Dacia, Renault, Peugeot...'}
                    value={form.brand}
                    onChange={(e) => setForm({ ...form, brand: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="vehicle-field-2" className={labelClass}>
                    Modèle *
                  </label>
                  <input
                    id="vehicle-field-2" aria-invalid={invalid('vehicle-field-2')} aria-describedby={invalid('vehicle-field-2') ? 'vehicle-field-error' : undefined}
                    type="text"
                    required
                    placeholder={isMoto ? 'Ex: NMAX 125, Forza 350, MT-07...' : 'Ex: Duster, Clio 5, 208...'}
                    value={form.model}
                    onChange={(e) => setForm({ ...form, model: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div>
                  <label htmlFor="vehicle-field-3" className={labelClass}>
                    Année *
                  </label>
                  <input
                    id="vehicle-field-3" aria-invalid={invalid('vehicle-field-3')} aria-describedby={invalid('vehicle-field-3') ? 'vehicle-field-error' : undefined}
                    type="number"
                    min="2000"
                    max={new Date().getFullYear() + 1}
                    value={form.year}
                    onChange={(e) => setForm({ ...form, year: Number(e.target.value) })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="vehicle-field-4" className={labelClass}>
                    Catégorie *
                  </label>
                  <select
                    id="vehicle-field-4" aria-invalid={invalid('vehicle-field-4')} aria-describedby={invalid('vehicle-field-4') ? 'vehicle-field-error' : undefined}
                    value={form.category}
                    onChange={(e) => {
                      const nextCategory = e.target.value;
                      setForm({
                        ...form,
                        category: nextCategory,
                        // Moto : boîte proposée selon la catégorie (modifiable ensuite)
                        ...(isMoto ? { transmission: nextCategory === 'Scooter' ? ('AUTOMATIC' as const) : ('MANUAL' as const) } : {}),
                      });
                    }}
                    required
                    className={inputClass}
                  >
                    <option value="" disabled>
                      Choisir…
                    </option>
                    {categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="vehicle-field-5" className={labelClass}>
                    {isMoto ? 'Boîte' : 'Transmission'}
                  </label>
                  <select
                    id="vehicle-field-5"
                    value={form.transmission}
                    onChange={(e) =>
                      setForm({ ...form, transmission: e.target.value as 'MANUAL' | 'AUTOMATIC' })
                    }
                    className={inputClass}
                  >
                    <option value="MANUAL">{isMoto ? 'Manuelle (embrayage)' : 'Manuelle'}</option>
                    <option value="AUTOMATIC">{isMoto ? 'Automatique (scooter)' : 'Automatique'}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="vehicle-field-6" className={labelClass}>
                    Carburant
                  </label>
                  <select
                    id="vehicle-field-6"
                    value={form.fuel}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        fuel: e.target.value as 'DIESEL' | 'GASOLINE' | 'HYBRID' | 'ELECTRIC',
                      })
                    }
                    className={inputClass}
                  >
                    {!isMoto && <option value="DIESEL">Diesel</option>}
                    <option value="GASOLINE">Essence</option>
                    {!isMoto && <option value="HYBRID">Hybride</option>}
                    <option value="ELECTRIC">Électrique</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div>
                  <label htmlFor="vehicle-field-7" className={labelClass}>
                    Places
                  </label>
                  <input
                    id="vehicle-field-7" aria-invalid={invalid('vehicle-field-7')} aria-describedby={invalid('vehicle-field-7') ? 'vehicle-field-error' : undefined}
                    type="number"
                    min={isMoto ? 1 : 2}
                    max={isMoto ? 2 : 9}
                    value={form.seats}
                    onChange={(e) => setForm({ ...form, seats: Number(e.target.value) })}
                    className={inputClass}
                  />
                </div>
                {isMoto ? (
                  <div>
                    <label htmlFor="vehicle-engine-cc" className={labelClass}>
                      Cylindrée (cm³) *
                    </label>
                    <input
                      id="vehicle-engine-cc" aria-invalid={invalid('vehicle-engine-cc')} aria-describedby={invalid('vehicle-engine-cc') ? 'vehicle-field-error' : undefined}
                      type="number"
                      min="49"
                      max="2500"
                      placeholder="Ex: 125"
                      value={form.engine_cc ?? ''}
                      onChange={(e) => setForm({ ...form, engine_cc: e.target.value ? Number(e.target.value) : null })}
                      className={inputClass}
                    />
                  </div>
                ) : (
                  <div>
                    <label htmlFor="vehicle-field-8" className={labelClass}>
                      Portes
                    </label>
                    <input
                    id="vehicle-field-8" aria-invalid={invalid('vehicle-field-8')} aria-describedby={invalid('vehicle-field-8') ? 'vehicle-field-error' : undefined}
                      type="number"
                      min="2"
                      max="5"
                      value={form.doors}
                      onChange={(e) => setForm({ ...form, doors: Number(e.target.value) })}
                      className={inputClass}
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="vehicle-field-9" className={labelClass}>
                    Kilométrage actuel
                  </label>
                  <input
                    id="vehicle-field-9"
                    type="number"
                    min="0"
                    placeholder="Ex: 42000"
                    value={form.mileage || ''}
                    onChange={(e) => setForm({ ...form, mileage: Number(e.target.value) })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="vehicle-field-10" className={labelClass}>
                    Immatriculation
                  </label>
                  <input
                    id="vehicle-field-10" aria-invalid={invalid('vehicle-field-10')} aria-describedby={invalid('vehicle-field-10') ? 'vehicle-field-error' : undefined}
                    type="text"
                    placeholder="Ex: 54321-A-50"
                    value={form.license_plate ?? ''}
                    onChange={(e) => setForm({ ...form, license_plate: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              {/* Voiture : climatisation réglable (affichée sur la fiche « Climatisation : Oui / Non ») */}
              {!isMoto && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="vehicle-air-conditioning" className={labelClass}>
                      Climatisation
                    </label>
                    <select
                      id="vehicle-air-conditioning"
                      value={form.air_conditioning ? 'yes' : 'no'}
                      onChange={(e) => {
                        const airConditioning = e.target.value === 'yes';
                        setForm({
                          ...form,
                          air_conditioning: airConditioning,
                          // Sans climatisation, l'équipement « Climatisation » (anciennes fiches) n'a plus de sens
                          features: airConditioning ? form.features : form.features.filter((f) => f !== 'Climatisation'),
                        });
                      }}
                      className={inputClass}
                    >
                      <option value="yes">Oui</option>
                      <option value="no">Non</option>
                    </select>
                  </div>
                  <p className="self-end text-xs leading-5 text-slate-500">
                    Affichée sur la fiche du véhicule : indiquez si la climatisation fonctionne réellement.
                  </p>
                </div>
              )}

              {isMoto && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="vehicle-license" className={labelClass}>
                      Permis exigé
                    </label>
                    <select
                      id="vehicle-license"
                      value={form.license_required ?? ''}
                      onChange={(e) =>
                        setForm({ ...form, license_required: (e.target.value || null) as MotorcycleLicense | null })
                      }
                      className={inputClass}
                    >
                      <option value="">À préciser au client</option>
                      {MOTORCYCLE_LICENSES.map((license) => (
                        <option key={license} value={license}>
                          {MOTORCYCLE_LICENSE_LABELS[license]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="self-end text-xs leading-5 text-slate-500">
                    Affiché au client avant sa demande. Indiquez le permis que votre agence exige réellement pour cette moto.
                  </p>
                </div>
              )}

              <div>
                <p id="vehicle-features-label" className="mb-2 block text-[13px] font-semibold text-slate-700">
                  Équipements & Options
                </p>
                <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vehicle-features-label">
                  {featureOptions.map((feat) => {
                    const active = form.features.includes(feat);
                    return (
                      <button
                        type="button"
                        key={feat}
                        onClick={() => toggleFeature(feat)}
                        aria-pressed={active}
                        className={cn(
                          'flex min-h-10 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-all',
                          active
                            ? 'border-brand bg-red-50 text-accent-text'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                        )}
                      >
                        {active && <Check className="h-3.5 w-3.5" />}
                        {feat}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Pricing */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                  <label htmlFor="vehicle-daily-price" className={labelClass}>
                    Prix par jour (DH) *
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="vehicle-daily-price" aria-invalid={invalid('vehicle-daily-price')} aria-describedby={invalid('vehicle-daily-price') ? 'vehicle-field-error' : undefined}
                      type="number"
                      required
                      min="50"
                      placeholder="Ex: 350"
                      value={form.daily_price || ''}
                      onChange={(e) => setForm({ ...form, daily_price: Number(e.target.value) })}
                      className={priceInputClass}
                    />
                    <span className="absolute right-3.5 top-2.5 text-sm font-semibold text-slate-400">
                      DH / jour
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    Tarif de base appliqué pour chaque jour de location sur la plateforme.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                  <label htmlFor="vehicle-deposit" className={labelClass}>
                    Caution exigée (DH) *
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="vehicle-deposit" aria-invalid={invalid('vehicle-deposit')} aria-describedby={invalid('vehicle-deposit') ? 'vehicle-field-error' : undefined}
                      type="number"
                      min="0"
                      value={form.deposit}
                      onChange={(e) => setForm({ ...form, deposit: Number(e.target.value) })}
                      className={priceInputClass}
                    />
                    <span className="absolute right-3.5 top-2.5 text-sm font-semibold text-slate-400">
                      DH
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    Montant de la préautorisation carte bancaire ou chèque de garantie à la remise
                    des clés.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 sm:col-span-2">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-slate-700">Assurance incluse dans le prix</p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="vehicle-insurance" className="mb-1 block text-xs font-semibold text-slate-600">
                        Couverture
                      </label>
                      <select
                        id="vehicle-insurance"
                        value={form.insurance_coverage ?? ''}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            insurance_coverage: (e.target.value || null) as EditableVehicle['insurance_coverage'],
                            ...(e.target.value ? {} : { insurance_excess: null }),
                          })
                        }
                        className={inputClass}
                      >
                        <option value="">Non renseignée</option>
                        <option value="THIRD_PARTY">Responsabilité civile (tiers)</option>
                        <option value="COMPREHENSIVE">Tous risques</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="vehicle-insurance-excess" className="mb-1 block text-xs font-semibold text-slate-600">
                        Franchise en cas de sinistre (DH)
                      </label>
                      <input
                        id="vehicle-insurance-excess"
                        type="number"
                        min="0"
                        disabled={!form.insurance_coverage}
                        value={form.insurance_excess ?? ''}
                        onChange={(e) => setForm({ ...form, insurance_excess: e.target.value === '' ? null : Number(e.target.value) })}
                        className={inputClass}
                      />
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Affiché sur la fiche du véhicule : le client sait ce qui est couvert avant de réserver.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="vehicle-field-11" className={labelClass}>
                    Durée minimale (jours)
                  </label>
                  <input
                    id="vehicle-field-11" aria-invalid={invalid('vehicle-field-11')} aria-describedby={invalid('vehicle-field-11') ? 'vehicle-field-error' : undefined}
                    type="number"
                    min="1"
                    max="30"
                    value={form.min_rental_days}
                    onChange={(e) => setForm({ ...form, min_rental_days: Number(e.target.value) })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="vehicle-field-12" className={labelClass}>
                    Prix semaine (Optionnel)
                  </label>
                  <input
                    id="vehicle-field-12" aria-invalid={invalid('vehicle-field-12')} aria-describedby={invalid('vehicle-field-12') ? 'vehicle-field-error' : undefined}
                    type="number"
                    min="0"
                    placeholder="Auto calculé si vide"
                    value={form.weekly_price ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        weekly_price: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="vehicle-field-13" className={labelClass}>
                    Prix mensuel (Optionnel)
                  </label>
                  <input
                    id="vehicle-field-13" aria-invalid={invalid('vehicle-field-13')} aria-describedby={invalid('vehicle-field-13') ? 'vehicle-field-error' : undefined}
                    type="number"
                    min="0"
                    placeholder="Auto calculé si vide"
                    value={form.monthly_price ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        monthly_price: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className={inputClass}
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Images & Publishing */}
          {step === 3 && (
            <div className="space-y-5">
              {/* Récapitulatif : relecture avant la création */}
              <div role="group" aria-label="Récapitulatif de la fiche" className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm sm:grid-cols-4">
                <div>
                  <p className="text-xs font-semibold text-slate-500">{isMoto ? 'Moto' : 'Véhicule'}</p>
                  <p className="font-semibold text-ink">{`${form.brand} ${form.model}`.trim() || '—'} {form.year}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500">Catégorie</p>
                  <p className="font-semibold text-ink">{form.category || '—'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500">Tarif</p>
                  <p className="font-semibold text-ink">{form.daily_price > 0 ? `${form.daily_price.toLocaleString('fr-FR')} DH / jour` : '—'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500">Caution</p>
                  <p className="font-semibold text-ink">{`${form.deposit.toLocaleString('fr-FR')} DH`}</p>
                </div>
              </div>

              {/* Image Uploader */}
              <div>
                <div className="mb-5">
                  <label htmlFor="vehicle-description" className={labelClass}>
                    Présentation {isMoto ? 'de la moto' : 'du véhicule'}
                  </label>
                  <textarea
                    id="vehicle-description"
                    rows={4}
                    maxLength={1500}
                    value={form.description ?? ''}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder={isMoto ? 'État, entretien, équipements (top-case, casques fournis…), conseils d’utilisation' : 'État, entretien, équipements, idéal pour… (ville, famille, longs trajets)'}
                    className="w-full resize-none rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    {(form.description ?? '').length}/1 500 caractères — affichée sur la fiche, elle aide le client à choisir.
                  </p>
                </div>
                <p id="vehicle-photos-label" className="mb-2 block text-[13px] font-semibold text-slate-700">
                  {isMoto ? 'Photos de la moto' : 'Photos du véhicule'}
                </p>
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  ref={fileInputRef}
                  onChange={(e) => void handleFileUpload(e.target.files)}
                  className="hidden"
                />

                <div
                  role="button"
                  tabIndex={uploading ? -1 : 0}
                  aria-labelledby="vehicle-photos-label"
                  aria-disabled={uploading || undefined}
                  onClick={() => {
                    if (!uploading) fileInputRef.current?.click();
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!uploading) setIsDragging(true);
                  }}
                  onDragLeave={(event) => {
                    event.preventDefault();
                    setIsDragging(false);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setIsDragging(false);
                    if (!uploading) {
                      void handleFileUpload(event.dataTransfer.files);
                    }
                  }}
                  onKeyDown={(event) => {
                    // Activation clavier de la zone de dépôt (Entrée / Espace)
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      if (!uploading) fileInputRef.current?.click();
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                    isDragging
                      ? 'border-brand bg-red-50/40'
                      : 'border-slate-300 bg-slate-50/70 hover:border-brand hover:bg-red-50/20'
                  )}
                >
                  {uploading ? (
                    <div className="flex flex-col items-center gap-2">
                      <Loader2 className="h-8 w-8 animate-spin text-accent-text" />
                      <p className="text-sm font-medium text-slate-600">
                        Envoi des photos en cours…
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-accent-text">
                        <Upload className="h-6 w-6" />
                      </div>
                      <p className="text-sm font-semibold text-slate-800">
                        Cliquez ou glissez-déposez des photos ici
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Formats acceptés : JPG, PNG, WebP — les photos sont allégées automatiquement
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Conseil photos : 4 vues minimum recommandées (non bloquant) */}
              {form.images.length < RECOMMENDED_PHOTOS && (
                <div role="status" className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                  <div>
                    <p className="font-semibold text-amber-900">
                      {form.images.length === 0
                        ? 'Aucune photo ajoutée pour l’instant'
                        : `${form.images.length} photo${form.images.length > 1 ? 's' : ''} sur les ${RECOMMENDED_PHOTOS} recommandées`}
                    </p>
                    <p className="mt-0.5 text-amber-700">
                      {isMoto
                        ? 'Montrez la moto de face, de profil, le tableau de bord et la selle : le client choisit sur ces photos.'
                        : 'Montrez l’extérieur (avant et arrière), l’intérieur et le coffre : le client choisit sur ces photos.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Photos Gallery */}
              {form.images.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">
                    Photos ajoutées ({form.images.length}) — La première photo est la photo principale
                  </p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {form.images.map((imgUrl, idx) => (
                      <div
                        key={imgUrl}
                        className={cn(
                          'group relative aspect-4/3 overflow-hidden rounded-xl border-2 bg-slate-100',
                          idx === 0 ? 'border-brand' : 'border-slate-200'
                        )}
                      >
                        <Image
                          src={imgUrl}
                          alt={`Photo ${idx + 1} sur ${form.images.length}`}
                          fill
                          className="object-cover"
                          unoptimized
                        />
                        {idx === 0 && (
                          <span className="absolute left-2 top-2 rounded-md bg-action px-1.5 py-0.5 text-[11px] font-bold text-white shadow">
                            Principale
                          </span>
                        )}
                        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-950/30 opacity-100 transition-opacity sm:bg-slate-950/50 sm:opacity-0 sm:backdrop-blur-xs sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                          {idx !== 0 && (
                            <button
                              type="button"
                              onClick={() => makePrimaryImage(idx)}
                              title="Définir comme photo principale"
                              aria-label="Définir comme photo principale"
                              className="rounded-lg bg-white/95 p-2 text-amber-600 shadow-sm hover:bg-white"
                            >
                              <Star className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeImage(idx)}
                            title="Supprimer la photo"
                            aria-label="Supprimer la photo"
                            className="rounded-lg bg-white/95 p-2 text-red-600 shadow-sm hover:bg-white"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Publication Settings */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 id="vehicle-publish-label" className={heading.sub}>
                      Publier immédiatement sur la marketplace
                    </h3>
                    <p id="vehicle-publish-hint" className="text-xs text-slate-500">
                      {canPublish ? 'Rend le véhicule visible par les clients lors des recherches sur ClickDrive.' : 'Ajoutez au moins une photo pour pouvoir publier cette annonce.'}
                    </p>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center has-[:disabled]:cursor-not-allowed">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="vehicle-publish-label"
                      aria-describedby="vehicle-publish-hint"
                      checked={form.published && canPublish}
                      disabled={!canPublish}
                      onChange={(e) => setForm({ ...form, published: e.target.checked })}
                      className="peer sr-only"
                    />
                    <div className="peer h-6 w-11 rounded-full bg-slate-300 peer-disabled:opacity-50 peer-checked:bg-brand after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:after:translate-x-full"></div>
                  </label>
                </div>
              </div>
            </div>
          )}

          </div>

          {/* Pied fixe : toujours visible, même au bas d'une longue étape */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:px-6 sm:py-4">
            {confirmClose ? (
              <div role="group" aria-label="Confirmer l’abandon" className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm font-medium text-slate-800">
                  Abandonner la saisie ? Les informations et les photos non enregistrées seront perdues.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmClose(false)}
                    className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:min-h-10"
                  >
                    Continuer la saisie
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="min-h-11 rounded-xl bg-ink px-4 text-sm font-semibold text-white hover:bg-slate-800 sm:min-h-10"
                  >
                    Abandonner
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div>
                  {step > 1 && (
                    <button
                      type="button"
                      onClick={() => goTo((step - 1) as 1 | 2)}
                      className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:min-h-10"
                    >
                      Précédent
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={requestClose}
                    className="min-h-11 rounded-xl px-4 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:min-h-10"
                  >
                    Annuler
                  </button>
                  {step < 3 ? (
                    <button
                      type="button"
                      onClick={handleNextStep}
                      className="min-h-11 rounded-xl bg-ink px-5 text-sm font-semibold text-white hover:bg-slate-800 sm:min-h-10"
                    >
                      Suivant
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={busy || uploading}
                      className="flex min-h-11 items-center gap-2 rounded-xl bg-action px-6 text-sm font-semibold text-white shadow hover:bg-red-700 disabled:opacity-50 sm:min-h-10"
                    >
                      {busy || uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      {uploading
                        ? 'Téléversement en cours...'
                        : busy
                          ? 'Enregistrement...'
                          : form.id
                            ? 'Enregistrer les modifications'
                            : 'Créer et enregistrer'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
