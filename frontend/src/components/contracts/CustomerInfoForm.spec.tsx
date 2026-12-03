// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, waitFor } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomerInfoRequest } from '@/lib/contracts/customer-info.service';
import { CustomerInfoForm } from './CustomerInfoForm';

const request = (overrides: Partial<CustomerInfoRequest> = {}): CustomerInfoRequest => ({
  reference: 'CD-2028-000123',
  locale: 'fr',
  agencyName: 'Agence Nador',
  status: 'PENDING_CUSTOMER_INFO',
  closed: false,
  blockedByAgency: false,
  fields: [
    { path: 'customer.passport_number', kind: 'text', maxLength: 20, label: 'Numéro de passeport', hint: 'Tel qu’il figure sur votre passeport' },
    { path: 'customer.license_issue_date', kind: 'date', maxLength: 10, label: 'Date de délivrance du permis' },
  ],
  ...overrides,
});

function stubFetch(response: { status: number; body: unknown }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(response.body), { status: response.status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('CustomerInfoForm', () => {
  it('affiche uniquement les champs demandés, avec libellés, aide, type de saisie et référence', () => {
    render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    expect(screen.getByText(/Agence Nador/)).toBeInTheDocument();
    expect(screen.getByText(/CD-2028-000123/)).toBeInTheDocument();
    expect(screen.getByLabelText('Numéro de passeport')).toHaveAttribute('type', 'text');
    expect(screen.getByText('Tel qu’il figure sur votre passeport')).toBeInTheDocument();
    expect(screen.getByLabelText('Date de délivrance du permis')).toHaveAttribute('type', 'date');
    expect(screen.queryByLabelText(/e-mail|téléphone|nom/i)).toBeNull();
  });

  it('formulaire vide : aucune requête, message d’erreur et champs signalés', async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch({ status: 200, body: {} });
    render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Corrigez les champs signalés');
    expect(screen.getByLabelText('Numéro de passeport')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('Ce champ est obligatoire.')).toHaveLength(2);
  });

  it('envoi : seules les valeurs saisies partent, avec le lien signé ; dossier complet → confirmation', async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch({ status: 200, body: { success: true, data: { request: request({ closed: true, fields: [] }) } } });
    render(<CustomerInfoForm initial={request()} exp="1700000000" sig="signature-signature-signature" />);
    await user.type(screen.getByLabelText('Numéro de passeport'), 'P1234567');
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/contracts/customer-info/CD-2028-000123');
    expect(JSON.parse(String(init.body))).toEqual({ exp: '1700000000', sig: 'signature-signature-signature', values: { 'customer.passport_number': 'P1234567' } });
    expect(await screen.findByText('Merci, votre dossier est complet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Envoyer à l’agence' })).toBeNull();
  });

  it('saisie partielle : confirmation et champs restants conservés', async () => {
    const user = userEvent.setup();
    stubFetch({
      status: 200,
      body: { success: true, data: { request: request({ fields: [{ path: 'customer.license_issue_date', kind: 'date', maxLength: 10, label: 'Date de délivrance du permis' }] }) } },
    });
    render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    await user.type(screen.getByLabelText('Numéro de passeport'), 'P1234567');
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));
    expect(await screen.findByText('Informations enregistrées')).toBeInTheDocument();
    expect(screen.queryByLabelText('Numéro de passeport')).toBeNull();
    expect(screen.getByLabelText('Date de délivrance du permis')).toBeInTheDocument();
  });

  it('erreurs du serveur : message sous chaque champ dans la langue, pas de perte de la saisie', async () => {
    const user = userEvent.setup();
    stubFetch({
      status: 422,
      body: { success: false, code: 'VALIDATION_FAILED', details: { errors: { 'customer.passport_number': 'INVALID', 'customer.license_issue_date': 'FUTURE_DATE' } } },
    });
    render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    await user.type(screen.getByLabelText('Numéro de passeport'), 'P1');
    await user.type(screen.getByLabelText('Date de délivrance du permis'), '2099-01-01');
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));
    expect(await screen.findByText('Valeur invalide : vérifiez le format.')).toBeInTheDocument();
    expect(screen.getByText('Cette date ne peut pas être dans le futur.')).toBeInTheDocument();
    expect(screen.getByLabelText('Numéro de passeport')).toHaveValue('P1');
  });

  it('lien expiré en cours de saisie, réseau coupé : messages clairs', async () => {
    const user = userEvent.setup();
    stubFetch({ status: 403, body: { success: false, error: 'Lien invalide ou expiré.' } });
    const { unmount } = render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    await user.type(screen.getByLabelText('Numéro de passeport'), 'P1234567');
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce lien ne fonctionne plus');
    unmount();

    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    render(<CustomerInfoForm initial={request()} exp="1" sig="s" />);
    await user.type(screen.getByLabelText('Numéro de passeport'), 'P1234567');
    await user.click(screen.getByRole('button', { name: 'Envoyer à l’agence' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Envoi impossible');
  });

  it('arabe : texte en arabe et lecture droite-à-gauche ; dossier clos : aucun formulaire', () => {
    const { container, unmount } = render(
      <CustomerInfoForm
        initial={request({ locale: 'ar', fields: [{ path: 'customer.passport_number', kind: 'text', maxLength: 20, label: 'رقم جواز السفر' }] })}
        exp="1"
        sig="s"
      />
    );
    expect(container.querySelector('section')).toHaveAttribute('dir', 'rtl');
    expect(container.querySelector('section')).toHaveAttribute('lang', 'ar');
    expect(screen.getByRole('button', { name: 'إرسال إلى الوكالة' })).toBeInTheDocument();
    unmount();

    render(<CustomerInfoForm initial={request({ closed: true, fields: [] })} exp="1" sig="s" />);
    expect(screen.getByText('Rien à compléter')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
