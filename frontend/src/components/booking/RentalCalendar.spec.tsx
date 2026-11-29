// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RentalCalendar, type RentalCalendarProps } from './RentalCalendar';

const TODAY = '2030-06-10';
const WINDOW_END = '2031-06-10';
// 20 → 24 juin occupés (bornes incluses)
const RANGES = [{ start: '2030-06-20', end: '2030-06-24' }];

function setup(overrides: Partial<RentalCalendarProps> = {}) {
  const props: RentalCalendarProps = {
    id: 'cal',
    mode: 'end',
    startDate: '2030-06-12',
    endDate: '2030-06-15',
    today: TODAY,
    windowEnd: WINDOW_END,
    ranges: RANGES,
    status: 'ready',
    onSelect: vi.fn(),
    onClose: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
  render(<RentalCalendar {...props} />);
  const day = (iso: string) => document.querySelector<HTMLButtonElement>(`button[data-date="${iso}"]`)!;
  return { props, day };
}

describe('RentalCalendar — jours déjà réservés', () => {
  it('affiche les jours occupés comme tels, annoncés « déjà réservé » et non sélectionnables', () => {
    const { day } = setup();
    for (const iso of ['2030-06-20', '2030-06-22', '2030-06-24']) {
      expect(day(iso)).toHaveAttribute('data-state', 'booked');
      expect(day(iso)).toHaveAttribute('aria-disabled', 'true');
      expect(day(iso).getAttribute('aria-label')).toMatch(/déjà réservé/);
    }
    expect(day('2030-06-19')).not.toHaveAttribute('aria-disabled');
    // après la réservation, le jour est libre mais hors de portée d'un retour depuis le 12 : grisé, sans être « réservé »
    expect(day('2030-06-25')).toHaveAttribute('data-state', 'afterBooked');
  });

  it('cliquer un jour réservé ne change rien', async () => {
    const user = userEvent.setup();
    const { props, day } = setup();
    await user.click(day('2030-06-22'));
    await user.click(day('2030-06-20'));
    await user.click(day('2030-06-24'));
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('retour : jusqu’à la veille du prochain jour réservé ; au-delà, les jours sont grisés', async () => {
    const user = userEvent.setup();
    const { props, day } = setup();
    expect(day('2030-06-19')).toHaveAttribute('data-state', 'free');
    expect(day('2030-06-26')).toHaveAttribute('data-state', 'afterBooked');
    expect(day('2030-06-26').getAttribute('aria-label')).toMatch(/retour impossible/);
    await user.click(day('2030-06-26'));
    expect(props.onSelect).not.toHaveBeenCalled();
    await user.click(day('2030-06-18'));
    expect(props.onSelect).toHaveBeenCalledWith({ startDate: '2030-06-12', endDate: '2030-06-18' }, true);
  });

  it('départ : le jour avant une réservation est refusé (le retour serait sur un jour réservé)', () => {
    const { day } = setup({ mode: 'start' });
    expect(day('2030-06-19')).toHaveAttribute('data-state', 'tooShort');
    expect(day('2030-06-18')).toHaveAttribute('data-state', 'free');
    expect(day('2030-06-25')).toHaveAttribute('data-state', 'free');
  });

  it('jours passés non sélectionnables', async () => {
    const user = userEvent.setup();
    const { props, day } = setup({ mode: 'start' });
    expect(day('2030-06-09')).toHaveAttribute('data-state', 'past');
    await user.click(day('2030-06-09'));
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('choisir un départ garde le retour s’il reste possible', async () => {
    const user = userEvent.setup();
    const { props, day } = setup({ mode: 'start' });
    await user.click(day('2030-06-13'));
    expect(props.onSelect).toHaveBeenCalledWith({ startDate: '2030-06-13', endDate: '2030-06-15' }, false);
  });

  it('départ après le retour courant : le retour devient le lendemain, et on passe au choix du retour', async () => {
    const user = userEvent.setup();
    const { props, day } = setup({ mode: 'start' });
    await user.click(day('2030-06-17'));
    expect(props.onSelect).toHaveBeenCalledWith({ startDate: '2030-06-17', endDate: '2030-06-18' }, false);
    expect(screen.getByText('Choisissez la date de retour')).toBeInTheDocument();
  });

  it('un retour qui franchirait des jours réservés n’est jamais conservé', async () => {
    const user = userEvent.setup();
    const { props, day } = setup({ mode: 'start', endDate: '2030-06-28' });
    await user.click(day('2030-06-17'));
    expect(props.onSelect).toHaveBeenCalledWith({ startDate: '2030-06-17', endDate: '2030-06-18' }, false);
  });

  it('départ inutilisable (dans une réservation) : on redemande d’abord le départ', () => {
    setup({ mode: 'end', startDate: '2030-06-21', endDate: '2030-06-23' });
    expect(screen.getByText('Choisissez la date de départ')).toBeInTheDocument();
  });

  it('chargement : message affiché, aucun choix possible tant que les jours réservés ne sont pas connus', async () => {
    const user = userEvent.setup();
    const { props, day } = setup({ status: 'loading', mode: 'start' });
    expect(screen.getByText('Chargement des jours déjà réservés…')).toBeInTheDocument();
    await user.click(day('2030-06-13'));
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('échec de chargement : alerte et bouton Réessayer', async () => {
    const user = userEvent.setup();
    const { props } = setup({ status: 'error', ranges: [] });
    expect(screen.getByRole('alert')).toHaveTextContent('Les jours déjà réservés n’ont pas pu être chargés');
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it('clavier : flèches entre les jours, Entrée sans effet sur un jour réservé, Échap ferme', async () => {
    const user = userEvent.setup();
    const { props, day } = setup();
    expect(day('2030-06-15')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(day('2030-06-16')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(day('2030-06-23')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(props.onSelect).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('PageSuivante passe au mois suivant', async () => {
    const user = userEvent.setup();
    const { day } = setup();
    await user.keyboard('{PageDown}');
    expect(day('2030-07-15')).toHaveFocus();
  });

  it('période affichée qui recouvre des jours réservés : ils restent barrés et un message l’explique', () => {
    const { day } = setup({ mode: 'start', startDate: '2030-06-19', endDate: '2030-06-26' });
    for (const iso of ['2030-06-20', '2030-06-22', '2030-06-24']) {
      expect(day(iso)).toHaveAttribute('data-state', 'booked');
      expect(day(iso)).toHaveAttribute('aria-disabled', 'true');
      expect(day(iso).className).toMatch(/line-through/);
    }
    expect(screen.getByText(/contiennent des jours déjà réservés/)).toBeInTheDocument();
  });

  it('départ affiché sur un jour réservé : jour barré, contour sur la borne, annoncé « déjà réservé » puis « date de départ »', () => {
    const { day } = setup({ mode: 'start', startDate: '2030-06-20', endDate: '2030-06-26' });
    expect(day('2030-06-20').className).toMatch(/line-through/);
    expect(day('2030-06-20').className).toMatch(/ring-ink/);
    expect(day('2030-06-20').getAttribute('aria-label')).toMatch(/déjà réservé.*date de départ/);
  });

  it('période libre : aucun message de conflit', () => {
    setup();
    expect(screen.queryByText(/contiennent des jours déjà réservés/)).not.toBeInTheDocument();
  });
});
