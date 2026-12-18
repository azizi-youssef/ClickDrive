import type { Metadata } from 'next';
import { heading } from '@/lib/design/tokens';
import { CustomerInfoForm } from '@/components/contracts/CustomerInfoForm';
import { verifyBookingLink } from '@/lib/auth/booking-access-link';
import { CUSTOMER_INFO_COPY } from '@/lib/contracts/customer-info-copy';
import { customerInfoService, type CustomerInfoRequest } from '@/lib/contracts/customer-info.service';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Informations pour votre contrat de location',
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ reference: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Page privée du client (sans compte) : complète les informations que le contrat de sa réservation exige. L'accès est le lien signé
 * « contract » reçu par e-mail (vérifié ici, puis de nouveau à chaque envoi). Un lien invalide, expiré ou une référence inconnue
 * donnent le même message : la page ne révèle jamais l'existence d'un dossier.
 */
export default async function CustomerInfoPage({ params, searchParams }: Props) {
  const { reference: raw } = await params;
  const query = await searchParams;
  const reference = decodeURIComponent(raw).trim().toUpperCase();
  const exp = typeof query.exp === 'string' ? query.exp : '';
  const sig = typeof query.sig === 'string' ? query.sig : '';

  let initial: CustomerInfoRequest | null = null;
  if (/^[A-Z0-9#-]{4,40}$/.test(reference) && verifyBookingLink('contract', reference, exp, sig)) {
    try {
      initial = await customerInfoService.getRequest(reference);
    } catch {
      initial = null;
    }
  }

  const invalid = CUSTOMER_INFO_COPY.fr;
  return (
    <div className="bg-slate-50 px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        {initial ? (
          <CustomerInfoForm initial={initial} exp={exp} sig={sig} />
        ) : (
          <div className="text-center" role="alert">
            <h1 className={heading.dialog}>{invalid.invalidTitle}</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">{invalid.invalidText}</p>
          </div>
        )}
      </div>
    </div>
  );
}
