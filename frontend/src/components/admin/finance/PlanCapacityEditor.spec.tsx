// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, waitFor } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanCapacityEditor } from './PlanCapacityEditor';
import type { SubscriptionPlan } from '@/types';

const pro = { id: 'p2', slug: 'pro', name: 'Pro', min_vehicles: 16, max_vehicles: 25, price_monthly: 400 } as SubscriptionPlan;
const business = { id: 'p3', slug: 'business', name: 'Business', min_vehicles: 26, max_vehicles: 35, price_monthly: 500 } as SubscriptionPlan;

function stubApi(response: { status: number; body: unknown }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(response.body), { status: response.status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('PlanCapacityEditor — capacité d’une formule', () => {
  it('affiche la capacité actuelle et annonce le nouveau minimum de la formule suivante', async () => {
    render(<PlanCapacityEditor plan={pro} nextPlan={business} onClose={() => undefined} onDone={() => undefined} />);
    expect(screen.getByRole('dialog', { name: /capacité de la formule pro/i })).toBeTruthy();
    const input = screen.getByLabelText(/nombre maximal de véhicules/i) as HTMLInputElement;
    expect(input.value).toBe('25');
    await userEvent.clear(input);
    await userEvent.type(input, '28');
    expect(screen.getByText(/« Business » commencera à 29 véhicules/)).toBeTruthy();
  });

  it('envoie formule, capacité et motif, puis transmet les formules mises à jour', async () => {
    const fetchMock = stubApi({ status: 200, body: { success: true, data: { changed: true, plans: [{ ...pro, max_vehicles: 28 }] } } });
    const onDone = vi.fn();
    render(<PlanCapacityEditor plan={pro} nextPlan={business} onClose={() => undefined} onDone={onDone} />);
    const input = screen.getByLabelText(/nombre maximal de véhicules/i);
    await userEvent.clear(input);
    await userEvent.type(input, '28');
    await userEvent.type(screen.getByLabelText(/motif/i), '  Nouvelle offre  ');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/admin/subscription-plans');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ planSlug: 'pro', maxVehicles: 28, reason: 'Nouvelle offre' });
    expect(onDone.mock.calls[0][1]).toBe('Pro : capacité portée à 28 véhicules.');
  });

  it('refus du serveur : message réel affiché, la fenêtre reste ouverte', async () => {
    stubApi({ status: 409, body: { success: false, error: '1 agence(s) abonnée(s) ont déjà plus de véhicules (jusqu’à 30).' } });
    const onDone = vi.fn();
    render(<PlanCapacityEditor plan={pro} nextPlan={business} onClose={() => undefined} onDone={onDone} />);
    await userEvent.type(screen.getByLabelText(/motif/i), 'Réduction');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect((await screen.findByRole('alert')).textContent).toContain('plus de véhicules');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('capacité nulle : bloquée par le formulaire (min 1), aucun appel réseau', async () => {
    const fetchMock = stubApi({ status: 200, body: { success: true, data: { plans: [] } } });
    render(<PlanCapacityEditor plan={pro} onClose={() => undefined} onDone={() => undefined} />);
    const input = screen.getByLabelText(/nombre maximal de véhicules/i);
    await userEvent.clear(input);
    await userEvent.type(input, '0');
    await userEvent.type(screen.getByLabelText(/motif/i), 'Test');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/nombre maximal de véhicules/i) as HTMLInputElement).validity.valid).toBe(false);
  });
});
