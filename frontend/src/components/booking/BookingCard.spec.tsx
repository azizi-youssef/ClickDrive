// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, waitFor, within } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { renderToString } from 'react-dom/server';
import { BookingCard } from './BookingCard';
import { testVehicle } from '@/tests/fixtures/vehicle';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getMessages } from '@/lib/i18n/messages';
import { formatDate } from '@/lib/i18n/format';
import type { Agency } from '@/types';

type FetchResult = { status: number; body: unknown } | Error;

function availabilityResponse(status: 'AVAILABLE' | 'UNAVAILABLE'): FetchResult {
  return { status: 200, body: { success: true, data: { status } } };
}

const unknownResponse: FetchResult = {
  status: 503,
  body: { success: false, error: 'Disponibilité non vérifiable.', data: { status: 'UNKNOWN' } },
};

let fetchMock: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

type BookedRange = { start: string; end: string };
/** Jours déjà réservés renvoyés par /unavailable-dates (aucun par défaut) ; `null` : la route échoue (503) */
let bookedRanges: BookedRange[] | null = [];

function bookedDaysResponse(): Response {
  if (bookedRanges === null) {
    return new Response(JSON.stringify({ success: false, error: 'Indisponible.', data: { status: 'UNKNOWN' } }), { status: 503 });
  }
  return new Response(JSON.stringify({ success: true, data: { from: '', to: '', closed: false, ranges: bookedRanges } }), { status: 200 });
}

/** Installe fetch : /unavailable-dates est servi à part, le reste passe par `availability` (seul compté par les tests) */
function stubFetch(availability: (input: RequestInfo | URL) => Promise<Response>) {
  fetchMock = vi.fn(availability);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/unavailable-dates') ? bookedDaysResponse() : fetchMock(input, init)
    )
  );
}

function queueFetch(...results: FetchResult[]) {
  const queue = [...results];
  stubFetch(async (input) => {
    const url = String(input);
    if (!url.includes('/availability')) throw new Error(`Requête inattendue : ${url}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

const bookButton = () => screen.getAllByRole('button').find((b) => b.getAttribute('type') === 'submit')!;

beforeEach(() => {
  vi.useRealTimers();
  bookedRanges = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BookingCard — disponibilité en trois états (fail-closed)', () => {
  it('AVAILABLE : disponibilité affichée et réservation possible', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);

    expect(await screen.findByText('Disponible pour ces dates')).toBeInTheDocument();
    expect(bookButton()).toHaveTextContent('Envoyer une demande');
    expect(bookButton()).not.toHaveAttribute('aria-disabled');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/vehicles\/11111111-1111-4111-8111-111111111111\/availability\?startDate=\d{4}-\d{2}-\d{2}&endDate=\d{4}-\d{2}-\d{2}$/),
      { cache: 'no-store' }
    );
  });

  it('UNAVAILABLE : indisponible, aucune demande possible', async () => {
    const user = userEvent.setup();
    queueFetch(availabilityResponse('UNAVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);

    expect(await screen.findAllByText('Indisponible pour ces dates')).not.toHaveLength(0);
    expect(bookButton()).toHaveAttribute('aria-disabled', 'true');
    expect(bookButton()).toHaveTextContent('Choisir d’autres dates');

    await user.click(bookButton());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('UNKNOWN (503) : « non vérifiée », jamais « disponible », relance possible', async () => {
    const user = userEvent.setup();
    queueFetch(unknownResponse, availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);

    expect(await screen.findAllByText('Disponibilité non vérifiée')).not.toHaveLength(0);
    expect(screen.queryByText('Disponible pour ces dates')).not.toBeInTheDocument();
    const alert = screen.getByRole('alert');
    const retry = within(alert).getByRole('button', { name: 'Réessayer la vérification' });
    expect(bookButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(retry);
    expect(await screen.findByText('Disponible pour ces dates')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('erreur réseau : traitée comme UNKNOWN (pas de repli sur le statut de flotte)', async () => {
    queueFetch(new TypeError('Failed to fetch'));
    render(<BookingCard vehicle={testVehicle({ status: 'AVAILABLE' })} />);

    expect(await screen.findAllByText('Disponibilité non vérifiée')).not.toHaveLength(0);
    expect(screen.queryByText('Disponible pour ces dates')).not.toBeInTheDocument();
    expect(bookButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('le calendrier ne laisse choisir qu’un retour postérieur au départ, et revérifie la disponibilité', async () => {
    const user = userEvent.setup();
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');
    const callsBefore = fetchMock.mock.calls.length;

    await user.click(screen.getByRole('button', { name: /^Retour,/ }));
    const grid = await screen.findByRole('grid');
    // Le calendrier s'ouvre sur le mois du retour actuel ; on choisit le premier jour libre qui le suit
    const endDay = grid.querySelector<HTMLButtonElement>('button[aria-label*="date de retour"]')!;
    expect(endDay).toBeInTheDocument();
    const target = [...grid.querySelectorAll<HTMLButtonElement>('button[data-state="free"]')].find(
      (day) => day.dataset.date! > endDay.dataset.date!
    )!;
    await user.click(target);

    // Calendrier refermé, nouvelle vérification envoyée pour la nouvelle période
    await waitFor(() => expect(screen.queryByRole('grid')).not.toBeInTheDocument());
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain(`endDate=${target.dataset.date}`);
  });

  it('jours déjà réservés : grisés dans le calendrier et impossibles à choisir', async () => {
    const user = userEvent.setup();
    const iso = (days: number) => {
      const d = new Date();
      d.setDate(d.getDate() + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    // Occupé du jour +6 au jour +8 ; période par défaut : aujourd'hui → +3
    bookedRanges = [{ start: iso(6), end: iso(8) }];
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');
    const callsBefore = fetchMock.mock.calls.length;

    await user.click(screen.getByRole('button', { name: /^Retour,/ }));
    const grid = await screen.findByRole('grid');
    const day = (offset: number) => grid.querySelector<HTMLButtonElement>(`button[data-date="${iso(offset)}"]`);
    await waitFor(() => expect(grid.querySelectorAll('button[data-state="booked"]').length).toBeGreaterThan(0));

    // Les jours réservés visibles dans le mois affiché : annoncés, non cliquables
    for (const offset of [6, 7, 8]) {
      const cell = day(offset);
      // Fin de mois : le jour peut être dans le mois suivant, hors de la grille affichée
      if (!cell) continue;
      expect(cell).toHaveAttribute('data-state', 'booked');
      expect(cell).toHaveAttribute('aria-disabled', 'true');
      expect(cell.getAttribute('aria-label')).toMatch(/déjà réservé/);
      await user.click(cell);
    }
    // Un retour au-delà de la réservation franchirait des jours réservés : grisé aussi
    const beyond = day(10);
    if (beyond) {
      expect(beyond).toHaveAttribute('data-state', 'afterBooked');
      await user.click(beyond);
    }
    // Rien n'a changé : calendrier ouvert, aucune nouvelle vérification de disponibilité
    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it('jours réservés non chargés : le calendrier reste utilisable, avec un avertissement et un nouvel essai', async () => {
    const user = userEvent.setup();
    bookedRanges = null;
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');

    await user.click(screen.getByRole('button', { name: /^Départ,/ }));
    expect(await screen.findByText(/Les jours déjà réservés n’ont pas pu être chargés/)).toBeInTheDocument();
    expect(screen.getByRole('grid')).toBeInTheDocument();
    bookedRanges = [];
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.queryByText(/n’ont pas pu être chargés/)).not.toBeInTheDocument());
  });
});

describe('BookingCard — rafraîchissement en arrière-plan', () => {
  it('retour sur l’onglet : l’état connu reste affiché pendant la vérification (bouton actif)', async () => {
    let release: () => void = () => undefined;
    let calls = 0;
    stubFetch(async () => {
      calls += 1;
      if (calls > 1) await new Promise<void>((resolve) => (release = resolve));
      return new Response(JSON.stringify({ success: true, data: { status: 'AVAILABLE' } }), { status: 200 });
    });
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(calls).toBe(2));
    // Vérification en cours : ni « Vérification… », ni bouton désactivé
    expect(screen.getByText('Disponible pour ces dates')).toBeInTheDocument();
    expect(bookButton()).toBeEnabled();
    expect(bookButton()).toHaveTextContent('Envoyer une demande');
    release();
  });

  it('un rafraîchissement en échec repasse en « non vérifiée » (fail-closed)', async () => {
    let calls = 0;
    stubFetch(async () => {
      calls += 1;
      if (calls > 1) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ success: true, data: { status: 'AVAILABLE' } }), { status: 200 });
    });
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');

    window.dispatchEvent(new Event('focus'));
    expect(await screen.findAllByText('Disponibilité non vérifiée')).not.toHaveLength(0);
    expect(bookButton()).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('BookingCard — remises longue durée de l’agence', () => {
  const tiers = [
    { min_days: 3, percent: 5 },
    { min_days: 7, percent: 10 },
  ];
  const discounted = () =>
    testVehicle({ daily_price: 300, agency: { id: '22222222-2222-4222-8222-222222222222', name: 'Agence Test', duration_discounts: tiers } as Agency });

  it('paliers affichés sous le prix ; remise appliquée au total (3 jours par défaut : −5 %)', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={discounted()} />);
    await screen.findByText('Disponible pour ces dates');

    expect(screen.getByText('Remises longue durée')).toBeInTheDocument();
    // Palier atteint mis en avant (coche + texte), l'autre palier simplement annoncé
    expect(screen.getByText('−5 % dès 3 jours').closest('li')).toHaveTextContent('(appliquée)');
    expect(screen.getByText('−10 % dès 7 jours').closest('li')).not.toHaveTextContent('(appliquée)');
    expect(screen.getByText('Encore 4 jours pour obtenir −10 %')).toBeInTheDocument();
    // 300 DH × 3 jours = 900 DH, remise −45 DH, total 855 DH, économie annoncée
    expect(screen.getByText('Remise longue durée (−5 %)')).toBeInTheDocument();
    expect(screen.getByText(/−45\sDH/)).toBeInTheDocument();
    expect(screen.getByText(/Vous économisez 45\sDH/)).toBeInTheDocument();
    expect(screen.getAllByText(/855\sDH/).length).toBeGreaterThan(0);
  });

  it('rendu serveur identique : paliers présents dans le HTML (pas d’écart à l’hydratation)', () => {
    const html = renderToString(
      <LanguageProvider locale="fr" messages={getMessages('fr')}>
        <BookingCard vehicle={discounted()} />
      </LanguageProvider>
    );
    expect(html).toContain('Remises longue durée');
    expect(html).toContain('−5 % dès 3 jours');
    expect(html).toContain('Remise longue durée (−5 %)');
  });

  it('agence sans remise : aucune mention', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');
    expect(screen.queryByText(/Remise longue durée/)).not.toBeInTheDocument();
  });
});

describe('BookingCard — dates reprises de la recherche', () => {
  const inDays = (days: number) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  // Les dates affichées sont lues dans le nom accessible des deux boutons : « Départ, 12 juil. 2026, samedi »
  const shownDates = () =>
    ['Départ', 'Retour'].map((label) => screen.getByRole('button', { name: new RegExp(`^${label},`) }).getAttribute('aria-label'));
  const longDate = (value: string) => `${formatDate(value, 'fr', 'medium')}, ${formatDate(value, 'fr', 'weekdayLong')}`;

  it('période à venir : dates affichées et vérifiées telles quelles', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    const period = { startDate: inDays(10), endDate: inDays(15) };
    render(<BookingCard vehicle={testVehicle()} requestedPeriod={period} />);

    await screen.findByText('Disponible pour ces dates');
    expect(shownDates()).toEqual([`Départ, ${longDate(period.startDate)}`, `Retour, ${longDate(period.endDate)}`]);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/vehicles/11111111-1111-4111-8111-111111111111/availability?startDate=${period.startDate}&endDate=${period.endDate}`,
      { cache: 'no-store' }
    );
  });

  it('période déjà passée : repli sur aujourd’hui + 3 jours', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} requestedPeriod={{ startDate: inDays(-5), endDate: inDays(-2) }} />);

    await screen.findByText('Disponible pour ces dates');
    expect(shownDates()).toEqual([`Départ, ${longDate(inDays(0))}`, `Retour, ${longDate(inDays(3))}`]);
  });
});

describe('BookingCard → modale de demande', () => {
  it('ouvre la demande avec le focus sur le premier champ ; Échap la ferme et rend le focus', async () => {
    const user = userEvent.setup();
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle()} />);
    await screen.findByText('Disponible pour ces dates');

    await user.click(bookButton());
    const dialog = await screen.findByRole('dialog', { name: 'Dacia Sandero 2024' });
    await waitFor(() => expect(within(dialog).getByLabelText(/Prénom/)).toHaveFocus());

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bookButton()).toHaveFocus();
  });
});

describe('BookingCard — remises distinctes voitures / motos', () => {
  const agency = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Agence Test',
    duration_discounts: [{ min_days: 7, percent: 10 }],
    motorcycle_duration_discounts: [{ min_days: 3, percent: 20 }],
  } as Agency;

  it('une moto : paliers et remise des motos (3 jours par défaut : −20 %)', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle({ daily_price: 150, vehicle_type: 'MOTORCYCLE', category: 'Scooter', agency })} />);
    await screen.findByText('Disponible pour ces dates');
    expect(screen.getByText('−20 % dès 3 jours').closest('li')).toHaveTextContent('(appliquée)');
    expect(screen.queryByText('−10 % dès 7 jours')).not.toBeInTheDocument();
    // 150 DH × 3 jours = 450 DH, remise −90 DH, total 360 DH
    expect(screen.getByText('Remise longue durée (−20 %)')).toBeInTheDocument();
    expect(screen.getAllByText(/360\sDH/).length).toBeGreaterThan(0);
  });

  it('une voiture de la même agence : paliers des voitures, pas de remise à 3 jours', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle({ daily_price: 300, vehicle_type: 'CAR', agency })} />);
    await screen.findByText('Disponible pour ces dates');
    expect(screen.getByText('−10 % dès 7 jours')).toBeInTheDocument();
    expect(screen.queryByText('−20 % dès 3 jours')).not.toBeInTheDocument();
    expect(screen.queryByText(/Remise longue durée \(/)).not.toBeInTheDocument();
  });
});

describe('BookingCard — présentation de la promotion', () => {
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const agency = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Agence Test',
    duration_discounts: [{ min_days: 3, percent: 5 }, { min_days: 7, percent: 10 }, { min_days: 30, percent: 20 }],
  } as Agency;

  it('8 jours : palier appliqué coché, palier dépassé atténué, économie et prix « au lieu de » ; palier de 30 jours trop loin pour une invitation', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(<BookingCard vehicle={testVehicle({ daily_price: 350, agency })} requestedPeriod={{ startDate: day(2), endDate: day(10) }} />);
    await screen.findByText('Disponible pour ces dates');
    const applied = screen.getByText('−10 % dès 7 jours').closest('li')!;
    expect(applied).toHaveTextContent('(appliquée)');
    expect(applied.className).toMatch(/\bbg-emerald-700\b/);
    expect(screen.getByText('−5 % dès 3 jours').closest('li')!.className).toMatch(/text-emerald-900\/55/);
    expect(screen.getByText('−20 % dès 30 jours').closest('li')!.className).toMatch(/\bborder-dashed\b/);
    expect(screen.getByText(/Vous économisez 280\sDH/)).toBeInTheDocument();
    expect(screen.getByText(/2\s520\sDH au lieu de 2\s800\sDH/)).toBeInTheDocument();
    expect(screen.queryByText(/^Encore \d+ jours/)).not.toBeInTheDocument();
    // L'économie n'est dite qu'une fois (plus de bandeau en double sous le récapitulatif)
    expect(screen.getAllByText(/Vous économisez/)).toHaveLength(1);
  });

  it('tarif semaine : économie indiquée à côté du tarif appliqué', async () => {
    queueFetch(availabilityResponse('AVAILABLE'));
    render(
      <BookingCard
        vehicle={testVehicle({ daily_price: 550, weekly_price: 3300, agency: { ...agency, duration_discounts: [] } as Agency })}
        requestedPeriod={{ startDate: day(2), endDate: day(10) }}
      />
    );
    await screen.findByText('Disponible pour ces dates');
    expect(screen.getByText(/Tarif semaine de l’agence appliqué · Vous économisez 629\sDH/)).toBeInTheDocument();
  });
});
