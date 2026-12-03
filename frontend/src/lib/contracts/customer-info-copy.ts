import type { FieldErrorCode } from './customer-info-fields';

/**
 * Textes de la saisie des informations du contrat par le client (page et e-mail) : français, anglais, arabe.
 * Les autres langues du site (espagnol, allemand, néerlandais) reçoivent l'anglais, plus largement compris que le français
 * pour ces clients ; la langue de la réservation (`customer_locale`) choisit le texte.
 */

export type CopyLocale = 'fr' | 'en' | 'ar';

export function copyLocale(locale: string | null | undefined): CopyLocale {
  if (locale === 'ar') return 'ar';
  if (locale === 'en' || locale === 'es' || locale === 'de' || locale === 'nl') return 'en';
  return 'fr';
}

type FieldCopy = { label: string; hint?: string };

export type CustomerInfoCopy = {
  title: string;
  intro: string;
  reference: string;
  privacy: string;
  submit: string;
  submitting: string;
  loading: string;
  successTitle: string;
  successText: string;
  partialTitle: string;
  partialText: string;
  closedTitle: string;
  closedText: string;
  invalidTitle: string;
  invalidText: string;
  errorSummary: string;
  networkError: string;
  fields: Record<string, FieldCopy>;
  errors: Record<FieldErrorCode, string>;
  notRequested: string;
  email: {
    subject: string;
    title: string;
    intro: string;
    listIntro: string;
    button: string;
    notice: string;
  };
};

export const CUSTOMER_INFO_COPY: Record<CopyLocale, CustomerInfoCopy> = {
  fr: {
    title: 'Informations pour votre contrat de location',
    intro: 'L’agence prépare votre contrat. Il manque quelques informations : complétez-les ci-dessous, cela prend une minute.',
    reference: 'Réservation',
    privacy: 'Ces informations sont transmises uniquement à l’agence qui loue le véhicule, pour établir votre contrat. Aucune photo de document n’est demandée.',
    submit: 'Envoyer à l’agence',
    submitting: 'Envoi…',
    loading: 'Chargement…',
    successTitle: 'Merci, votre dossier est complet',
    successText: 'L’agence a reçu vos informations et prépare votre contrat. Vous le signerez à la remise du véhicule.',
    partialTitle: 'Informations enregistrées',
    partialText: 'Il reste quelques informations à compléter ci-dessous.',
    closedTitle: 'Rien à compléter',
    closedText: 'Votre dossier ne demande plus d’information pour le moment. L’agence vous contactera si besoin.',
    invalidTitle: 'Lien invalide ou expiré',
    invalidText: 'Ce lien ne fonctionne plus. Contactez l’agence pour recevoir un nouveau lien.',
    errorSummary: 'Corrigez les champs signalés puis réessayez.',
    networkError: 'Envoi impossible pour le moment. Vérifiez votre connexion et réessayez.',
    fields: {
      'customer.passport_number': { label: 'Numéro de passeport', hint: 'Tel qu’il figure sur votre passeport' },
      'customer.address': { label: 'Adresse complète', hint: 'Numéro, rue, ville, pays' },
      'customer.license_issue_date': { label: 'Date de délivrance du permis' },
      'customer.license_category': { label: 'Catégorie du permis', hint: 'Par exemple B, A ou A1' },
      'customer.cin': { label: 'Numéro de CIN', hint: 'Carte d’identité nationale' },
      'customer.license_number': { label: 'Numéro du permis de conduire' },
      'customer.birth_date': { label: 'Date de naissance' },
      'customer.license_expiry_date': { label: 'Date d’expiration du permis', hint: 'Le permis doit être valide jusqu’à la restitution du véhicule' },
      'customer.country': { label: 'Pays de résidence' },
    },
    errors: {
      REQUIRED: 'Ce champ est obligatoire.',
      INVALID: 'Valeur invalide : vérifiez le format.',
      FUTURE_DATE: 'Cette date ne peut pas être dans le futur.',
      TOO_OLD: 'Cette date semble trop ancienne : vérifiez-la.',
      UNDERAGE: 'Le conducteur doit avoir au moins 18 ans.',
      LICENSE_EXPIRES_BEFORE_RETURN: 'Le permis expire avant la fin de la location.',
    },
    notRequested: 'Information non demandée pour ce contrat.',
    email: {
      subject: 'Complétez votre dossier de location',
      title: 'Informations pour votre contrat',
      intro: 'Votre demande a été acceptée par {agency} (réservation {reference}). Pour préparer votre contrat de location, l’agence a besoin de quelques informations.',
      listIntro: 'Informations à compléter :',
      button: 'Compléter mon dossier',
      notice: 'Ce lien est personnel et valable 30 jours. Ne le partagez pas. Aucune photo de document n’est demandée.',
    },
  },
  en: {
    title: 'Information for your rental contract',
    intro: 'The agency is preparing your contract. A few details are missing: please complete them below, it only takes a minute.',
    reference: 'Booking',
    privacy: 'This information is sent only to the agency renting the vehicle, to draw up your contract. No photo of any document is requested.',
    submit: 'Send to the agency',
    submitting: 'Sending…',
    loading: 'Loading…',
    successTitle: 'Thank you, your file is complete',
    successText: 'The agency has received your details and is preparing your contract. You will sign it when you collect the vehicle.',
    partialTitle: 'Information saved',
    partialText: 'A few details are still missing below.',
    closedTitle: 'Nothing to complete',
    closedText: 'Your file does not need any more information right now. The agency will contact you if needed.',
    invalidTitle: 'Invalid or expired link',
    invalidText: 'This link no longer works. Please contact the agency to receive a new one.',
    errorSummary: 'Please correct the highlighted fields and try again.',
    networkError: 'Unable to send right now. Check your connection and try again.',
    fields: {
      'customer.passport_number': { label: 'Passport number', hint: 'As shown on your passport' },
      'customer.address': { label: 'Full address', hint: 'Number, street, city, country' },
      'customer.license_issue_date': { label: 'Driving licence issue date' },
      'customer.license_category': { label: 'Licence category', hint: 'For example B, A or A1' },
      'customer.cin': { label: 'National ID number (CIN)' },
      'customer.license_number': { label: 'Driving licence number' },
      'customer.birth_date': { label: 'Date of birth' },
      'customer.license_expiry_date': { label: 'Licence expiry date', hint: 'The licence must be valid until the vehicle is returned' },
      'customer.country': { label: 'Country of residence' },
    },
    errors: {
      REQUIRED: 'This field is required.',
      INVALID: 'Invalid value: please check the format.',
      FUTURE_DATE: 'This date cannot be in the future.',
      TOO_OLD: 'This date looks too old: please check it.',
      UNDERAGE: 'The driver must be at least 18 years old.',
      LICENSE_EXPIRES_BEFORE_RETURN: 'The licence expires before the end of the rental.',
    },
    notRequested: 'This information is not requested for this contract.',
    email: {
      subject: 'Complete your rental file',
      title: 'Information for your contract',
      intro: 'Your request was accepted by {agency} (booking {reference}). To prepare your rental contract, the agency needs a few details.',
      listIntro: 'Details to complete:',
      button: 'Complete my file',
      notice: 'This link is personal and valid for 30 days. Do not share it. No photo of any document is requested.',
    },
  },
  ar: {
    title: 'معلومات لعقد الكراء الخاص بك',
    intro: 'تقوم الوكالة بإعداد عقدك. تنقصنا بعض المعلومات: يرجى استكمالها أدناه، فهي لا تستغرق سوى دقيقة.',
    reference: 'الحجز',
    privacy: 'تُرسل هذه المعلومات فقط إلى الوكالة المؤجرة للسيارة من أجل إعداد عقدك. لا يُطلب منك أي تصوير للوثائق.',
    submit: 'إرسال إلى الوكالة',
    submitting: 'جارٍ الإرسال…',
    loading: 'جارٍ التحميل…',
    successTitle: 'شكرًا، ملفك مكتمل',
    successText: 'استلمت الوكالة معلوماتك وتقوم بإعداد عقدك. ستوقّعه عند استلام السيارة.',
    partialTitle: 'تم حفظ المعلومات',
    partialText: 'لا تزال بعض المعلومات ناقصة أدناه.',
    closedTitle: 'لا شيء لاستكماله',
    closedText: 'ملفك لا يحتاج إلى معلومات إضافية حاليًا. ستتصل بك الوكالة عند الحاجة.',
    invalidTitle: 'رابط غير صالح أو منتهي الصلاحية',
    invalidText: 'لم يعد هذا الرابط صالحًا. اتصل بالوكالة للحصول على رابط جديد.',
    errorSummary: 'صحّح الحقول المشار إليها ثم أعد المحاولة.',
    networkError: 'تعذّر الإرسال حاليًا. تحقق من اتصالك وأعد المحاولة.',
    fields: {
      'customer.passport_number': { label: 'رقم جواز السفر', hint: 'كما هو مكتوب في جواز سفرك' },
      'customer.address': { label: 'العنوان الكامل', hint: 'الرقم، الشارع، المدينة، البلد' },
      'customer.license_issue_date': { label: 'تاريخ إصدار رخصة السياقة' },
      'customer.license_category': { label: 'فئة الرخصة', hint: 'مثال: B أو A أو A1' },
      'customer.cin': { label: 'رقم البطاقة الوطنية' },
      'customer.license_number': { label: 'رقم رخصة السياقة' },
      'customer.birth_date': { label: 'تاريخ الميلاد' },
      'customer.license_expiry_date': { label: 'تاريخ انتهاء الرخصة', hint: 'يجب أن تكون الرخصة صالحة إلى حين إرجاع السيارة' },
      'customer.country': { label: 'بلد الإقامة' },
    },
    errors: {
      REQUIRED: 'هذا الحقل إلزامي.',
      INVALID: 'قيمة غير صالحة: تحقق من الصيغة.',
      FUTURE_DATE: 'لا يمكن أن يكون هذا التاريخ في المستقبل.',
      TOO_OLD: 'يبدو هذا التاريخ قديمًا جدًا: تحقق منه.',
      UNDERAGE: 'يجب ألا يقل عمر السائق عن 18 سنة.',
      LICENSE_EXPIRES_BEFORE_RETURN: 'تنتهي الرخصة قبل نهاية مدة الكراء.',
    },
    notRequested: 'هذه المعلومة غير مطلوبة لهذا العقد.',
    email: {
      subject: 'أكمل ملف الكراء الخاص بك',
      title: 'معلومات لعقدك',
      intro: 'تم قبول طلبك من طرف {agency} (الحجز {reference}). لإعداد عقد الكراء، تحتاج الوكالة إلى بعض المعلومات.',
      listIntro: 'المعلومات المطلوب استكمالها:',
      button: 'استكمال ملفي',
      notice: 'هذا الرابط شخصي وصالح لمدة 30 يومًا. لا تشاركه. لا يُطلب منك أي تصوير للوثائق.',
    },
  },
};
