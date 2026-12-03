// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, waitFor } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BookingContractCard } from './BookingContractCard';
import type { ContractPermissions } from './contracts-client';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const BOOKING = '22222222-2222-4222-8222-222222222222';
const CONTRACT = '33333333-3333-4333-8333-333333333333';
const ALL: ContractPermissions = { read: true, manage: true, generate: true, sign: true, archive: true };

const summary = (status: string, extra: Record<string, unknown> = {}) => ({
  id: CONTRACT,
  bookingId: BOOKING,
  reference: 'CTR-20281201-0001',
  status,
  missingFields: [],
  generationCount: 1,
  generatedAt: '2028-12-01T10:00:00Z',
  signedAt: null,
  lastErrorCode: null,
  ...extra,
});
const detail = (status: string, extra: Record<string, unknown> = {}) => ({
  ...summary(status, extra),
  template: { name: 'Contrat voiture', vehicleType: 'CAR', language: 'fr' },
  events: [{ id: 'e1', type: 'CONTRACT_CREATED', from: null, to: 'PENDING_CUSTOMER_INFO', metadata: {}, at: '2028-12-01T09:00:00Z' }],
});

type Call = { url: string; init?: RequestInit };

function stubApi(status: string | null, extra: Record<string, unknown> = {}, handler?: (call: Call) => Response | null) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const custom = handler?.({ url, init });
      if (custom) return custom;
      const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
      if (url.includes('?bookingId=')) return ok(status ? [summary(status, extra)] : []);
      if (url.endsWith(`/contracts/${CONTRACT}`)) return ok(detail(status ?? 'GENERATED', extra));
      return ok({});
    })
  );
  return calls;
}

const renderCard = (permissions: ContractPermissions = ALL, bookingStatus = 'APPROVED') =>
  render(<BookingContractCard agencyId={AGENCY} bookingId={BOOKING} bookingStatus={bookingStatus} permissions={permissions} />);

afterEach(() => vi.unstubAllGlobals());

describe('BookingContractCard', () => {
  it('aucun contrat : création proposée avec le droit de génération, jamais sans', async () => {
    const user = userEvent.setup();
    const calls = stubApi(null);
    const { unmount } = renderCard();
    await user.click(await screen.findByRole('button', { name: /Créer le contrat/ }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.init?.method === 'POST')!;
    expect(post.url).toBe(`/api/agencies/${AGENCY}/contracts`);
    expect(JSON.parse(String(post.init?.body))).toEqual({ bookingId: BOOKING });
    unmount();

    stubApi(null);
    renderCard({ ...ALL, generate: false });
    expect(await screen.findByText('Vous n’avez pas le droit de créer un contrat.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Créer le contrat/ })).toBeNull();
  });

  it('réservation non approuvée : création impossible', async () => {
    stubApi(null);
    renderCard(ALL, 'PENDING');
    expect(await screen.findByText(/une fois la réservation approuvée/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Créer le contrat/ })).toBeDisabled();
  });

  it('prêt pour la signature : dépôt exige un fichier ET la confirmation explicite, puis envoie confirmed=true', async () => {
    const user = userEvent.setup();
    const calls = stubApi('READY_FOR_SIGNATURE');
    renderCard();
    await user.click(await screen.findByRole('button', { name: /Déposer le contrat signé/ }));

    const confirm = screen.getByRole('button', { name: 'Confirmer la signature' });
    expect(confirm).toBeDisabled();
    const file = new File([new Uint8Array([37, 80, 68, 70])], 'signe.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText(/Scan du contrat signé/), file);
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(calls.some((call) => call.url.endsWith('/signed'))).toBe(true));
    const signed = calls.find((call) => call.url.endsWith('/signed'))!;
    expect(signed.url).toBe(`/api/agencies/${AGENCY}/contracts/${CONTRACT}/signed`);
    const form = signed.init?.body as FormData;
    expect(form.get('confirmed')).toBe('true');
    expect((form.get('file') as File).name).toBe('signe.pdf');
  });

  it('sans le droit de signature : aucun bouton de dépôt', async () => {
    stubApi('READY_FOR_SIGNATURE');
    renderCard({ ...ALL, sign: false });
    await screen.findByText('Prêt pour la signature');
    expect(screen.queryByRole('button', { name: /Déposer le contrat signé/ })).toBeNull();
  });

  it('refus du serveur à la signature : message affiché, contrat inchangé', async () => {
    const user = userEvent.setup();
    stubApi('READY_FOR_SIGNATURE', {}, ({ url }) =>
      url.endsWith('/signed') ? new Response(JSON.stringify({ success: false, error: 'Ce contrat est déjà signé.', code: 'already_signed' }), { status: 409 }) : null
    );
    renderCard();
    await user.click(await screen.findByRole('button', { name: /Déposer le contrat signé/ }));
    await user.upload(screen.getByLabelText(/Scan du contrat signé/), new File([new Uint8Array([1])], 'a.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Confirmer la signature' }));
    expect(await screen.findByText('Ce contrat est déjà signé.')).toBeInTheDocument();
  });

  it('contrat signé : conservé tel quel, ni dépôt ni regénération, archivage possible avec le droit', async () => {
    stubApi('SIGNED', { signedAt: '2028-12-02T09:00:00Z' });
    renderCard();
    expect(await screen.findByText(/ne peut être ni modifié ni remplacé/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Déposer le contrat signé/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Regénérer/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Générer le contrat/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archiver' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Contrat signé/ })).toBeInTheDocument();
  });

  it('annulation : motif obligatoire (3 caractères) avant l’envoi', async () => {
    const user = userEvent.setup();
    const calls = stubApi('GENERATED');
    renderCard();
    await user.click(await screen.findByRole('button', { name: 'Annuler le contrat' }));
    const confirm = screen.getAllByRole('button', { name: 'Annuler le contrat' }).at(-1)!;
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Motif de l’annulation/), 'Erreur de saisie');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(calls.some((call) => call.url.endsWith('/lifecycle'))).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.url.endsWith('/lifecycle'))!.init?.body))).toEqual({ action: 'void', reason: 'Erreur de saisie' });
  });

  it('informations manquantes : liste affichée et génération proposée uniquement avec le droit', async () => {
    stubApi('PENDING_CUSTOMER_INFO', { missingFields: ['customer.passport_number'] });
    renderCard({ ...ALL, generate: false });
    expect(await screen.findByText('Informations manquantes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Générer le contrat/ })).toBeNull();
  });

  it('historique du contrat affiché en français', async () => {
    stubApi('GENERATED');
    renderCard();
    expect(await screen.findByText('Contrat créé')).toBeInTheDocument();
  });
});
