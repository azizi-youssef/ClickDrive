// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}));

import { AgencyFleetPanel } from './AgencyFleetPanel';

let subscriptionOk = false;

beforeEach(() => {
  subscriptionOk = false;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.pathname.endsWith('/subscription')) {
        return subscriptionOk
          ? json({
              success: true,
              data: {
                id: 's1', agency_id: 'ag-1', plan: { name: 'Pro' }, status: 'ACTIVE', current_vehicles_count: 3, vehicle_capacity: 30,
                capacity_usage_pct: 10, is_at_capacity: false, can_add_vehicle: true,
              },
            })
          : json({ success: false, error: 'indisponible' }, 500);
      }
      if (url.pathname === '/api/subscriptions/plans') return json({ success: true, data: [] });
      if (url.pathname.endsWith('/vehicles')) return json({ success: true, data: [], meta: { total: 0, totalPages: 1 } });
      return json({}, 404);
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mount = () => render(<AgencyFleetPanel agencyId="ag-1" vehicleType="CAR" canManage onNotify={() => undefined} />);

describe('Flotte — carte de capacité du parc', () => {
  it('abonnement indisponible : message et « Réessayer » (plus de cadre gris permanent) ; la flotte reste consultable', async () => {
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText('La capacité de votre parc n’a pas pu être chargée.')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Chargement de la capacité du parc' })).not.toBeInTheDocument();

    subscriptionOk = true;
    await user.click(screen.getByRole('button', { name: /Réessayer/ }));
    expect(await screen.findByText('Capacité du parc')).toBeInTheDocument();
    expect(screen.queryByText('La capacité de votre parc n’a pas pu être chargée.')).not.toBeInTheDocument();
  });
});

describe('Flotte — option « En cours d’entretien »', () => {
  const row = (status: string) => ({
    id: 'veh-1', brand: 'Dacia', model: 'Logan', year: 2022, category: 'Économique', transmission: 'MANUAL', fuel: 'DIESEL',
    seats: 5, doors: 4, air_conditioning: true, mileage: 1000, daily_price: 300, deposit: 2000, min_rental_days: 1,
    status, published: true, license_plate: '1234-A-5', images: [], features: [], created_at: '2026-01-01T00:00:00Z',
  });

  const stub = (status: string, patch = vi.fn<(init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost');
        const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });
        if (init?.method === 'PATCH') return patch(init);
        if (url.pathname.endsWith('/subscription')) return json({ success: false }, 500);
        if (url.pathname === '/api/subscriptions/plans') return json({ success: true, data: [] });
        if (url.pathname.endsWith('/vehicles')) return json({ success: true, data: [row(status)], meta: { total: 1, totalPages: 1 } });
        return json({}, 404);
      })
    );
    return patch;
  };

  it('un véhicule disponible passe en entretien : PATCH { status: MAINTENANCE }', async () => {
    const patch = stub('AVAILABLE');
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Mettre en cours d’entretien' }));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((patch.mock.calls[0] as unknown as [RequestInit])[0].body))).toEqual({ status: 'MAINTENANCE' });
  });

  it('un véhicule en entretien revient en service : PATCH { status: AVAILABLE }', async () => {
    const patch = stub('MAINTENANCE');
    const user = userEvent.setup();
    mount();
    const button = await screen.findByRole('button', { name: 'Remettre en service' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await user.click(button);
    expect(JSON.parse(String((patch.mock.calls[0] as unknown as [RequestInit])[0].body))).toEqual({ status: 'AVAILABLE' });
  });

  it.each(['RENTED', 'BLOCKED'])('un véhicule %s n’a pas le bouton (son statut est conservé)', async (status) => {
    stub(status);
    mount();
    await screen.findByText(/Dacia/);
    expect(screen.queryByRole('button', { name: /entretien|Remettre en service/ })).not.toBeInTheDocument();
  });

  it('sans la permission de gestion, aucun bouton', async () => {
    stub('AVAILABLE');
    render(<AgencyFleetPanel agencyId="ag-1" vehicleType="CAR" canManage={false} onNotify={() => undefined} />);
    await screen.findByText(/Dacia/);
    expect(screen.queryByRole('button', { name: 'Mettre en cours d’entretien' })).not.toBeInTheDocument();
  });
});
