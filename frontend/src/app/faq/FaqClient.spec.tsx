// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, within } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FaqClient } from './FaqClient';

vi.mock('next/image', () => ({ default: () => null }));

const headingLevels = () => [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1]));
/** Aucun saut de niveau vers le bas (h1 → h3 interdit) : critère « heading-order » de WCAG */
const hasNoSkippedLevel = () => headingLevels().every((level, index, all) => index === 0 || level - all[index - 1]! <= 1);

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  window.location.hash = '';
});

describe('Page d’aide — structure et accessibilité', () => {
  it('sans recherche : h1 → h2 (thèmes) → h3 (questions), sans repère de page par réponse', () => {
    render(<FaqClient />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThanOrEqual(5);
    expect(hasNoSkippedLevel()).toBe(true);
    // Un role="region" par réponse noyait la navigation (11 repères) : le bouton annonce déjà son panneau
    // (les deux <section> nommées de la page restent des repères légitimes)
    expect(document.querySelectorAll('[role="region"]')).toHaveLength(0);
  });

  it('chaque question est un bouton qui annonce son état et son panneau', () => {
    render(<FaqClient />);
    const first = screen.getByRole('button', { name: /Comment fonctionne ClickDrive Nador/ });
    expect(first).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(first.getAttribute('aria-controls')!)!;
    expect(panel).not.toHaveAttribute('hidden');
    const other = screen.getByRole('button', { name: /Puis-je annuler/ });
    expect(other).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(other.getAttribute('aria-controls')!)).toHaveAttribute('hidden');
  });

  it('recherche : titre de niveau 2 masqué, plus de saut du h1 au h3', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    await user.type(screen.getByRole('searchbox'), 'caution');
    expect(screen.getAllByRole('button', { name: /caution/i }).length).toBeGreaterThan(0);
    const hidden = screen.getByRole('heading', { level: 2, name: 'Questions et réponses' });
    expect(hidden).toHaveClass('sr-only');
    expect(hasNoSkippedLevel()).toBe(true);
    expect(document.querySelectorAll('[role="region"]')).toHaveLength(0);
  });

  it('thème choisi : même titre masqué, même ordre de titres', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    await user.click(screen.getByRole('button', { name: /^Réservation/ }));
    expect(screen.getByRole('heading', { level: 2, name: 'Questions et réponses' })).toBeInTheDocument();
    expect(hasNoSkippedLevel()).toBe(true);
  });

  it('résultat vide : titre de niveau 2 et sortie proposée', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    await user.type(screen.getByRole('searchbox'), 'zzzxxx');
    expect(screen.getByRole('heading', { level: 2, name: 'Aucune question ne correspond' })).toBeInTheDocument();
    expect(hasNoSkippedLevel()).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Voir toutes les questions' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getAllByRole('heading', { level: 3 }).length).toBeGreaterThan(5);
  });
});

describe('Page d’aide — recherche et ouverture des réponses', () => {
  it('pendant une recherche, une réponse ouverte peut être refermée (puis rouverte)', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    await user.type(screen.getByRole('searchbox'), 'caution');
    const question = screen.getByRole('button', { name: /Quel montant de caution/ });
    expect(question).toHaveAttribute('aria-expanded', 'true');
    await user.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(question.getAttribute('aria-controls')!)).toHaveAttribute('hidden');
    await user.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'true');
  });

  it('une nouvelle saisie rouvre les réponses refermées', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    const search = screen.getByRole('searchbox');
    await user.type(search, 'caution');
    const question = screen.getByRole('button', { name: /Quel montant de caution/ });
    await user.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'false');
    await user.type(search, '{Backspace}');
    expect(screen.getByRole('button', { name: /Quel montant de caution/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('la fermeture faite pendant une recherche ne touche pas l’état hors recherche', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    // La première question est ouverte par défaut ; on cherche autre chose, on referme, on efface
    await user.type(screen.getByRole('searchbox'), 'annuler');
    await user.click(screen.getByRole('button', { name: /Puis-je annuler/ }));
    await user.click(screen.getByRole('button', { name: 'Effacer la recherche' }));
    expect(screen.getByRole('button', { name: /Comment fonctionne ClickDrive Nador/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /Puis-je annuler/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('annonce le nombre de réponses et met le terme en évidence', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    await user.type(screen.getByRole('searchbox'), 'aeroport');
    expect(screen.getByText(/réponse.* pour « aeroport »/)).toBeInTheDocument();
    expect(document.querySelectorAll('mark').length).toBeGreaterThan(0);
  });

  it('lien direct #caution : ouvre la question visée', () => {
    window.location.hash = '#caution';
    render(<FaqClient />);
    expect(screen.getByRole('button', { name: /Quel montant de caution/ })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('Page d’aide — garde-fous de conception (régression)', () => {
  it('champ de recherche : anneau de focus de la charte, jamais le voile ink/10 de 1,2:1', () => {
    render(<FaqClient />);
    const search = screen.getByRole('searchbox');
    expect(search.className).toMatch(/focus-visible:outline-2/);
    expect(search.className).toMatch(/focus-visible:outline-focus/);
    expect(search.className).not.toMatch(/ring-ink\/10/);
    expect(search.className).not.toMatch(/focus:outline-none/);
  });

  it('placeholder et icônes assez contrastés : pas de slate-400 (2,4 à 2,6:1)', async () => {
    const user = userEvent.setup();
    const { container } = render(<FaqClient />);
    expect(screen.getByRole('searchbox').className).toMatch(/placeholder:text-ink-secondary/);
    await user.type(screen.getByRole('searchbox'), 'a');
    expect(container.innerHTML).not.toMatch(/slate-400/);
  });

  it('placeholder trop long pour l’écran : terminé par « … » (ellipse), croix de droite seulement avec une saisie', async () => {
    const user = userEvent.setup();
    render(<FaqClient />);
    const search = screen.getByRole('searchbox');
    expect(search.className).toMatch(/\btext-ellipsis\b/);
    expect(search.className).toMatch(/\bpe-4\b/);
    await user.type(search, 'a');
    expect(search.className).toMatch(/\bpe-12\b/);
  });

  it('lien vers la question : cible tactile de 44 px sur mobile', () => {
    render(<FaqClient />);
    const link = screen.getAllByRole('link', { name: 'Lien vers cette question' })[0]!;
    expect(link.className).toMatch(/\bmin-h-11\b/);
  });

  it('bandeau final : boutons sur une seule ligne, jamais comprimés', () => {
    render(<FaqClient />);
    const band = screen.getByRole('heading', { level: 2, name: 'Vous avez encore une question ?' }).closest('.rounded-3xl') as HTMLElement;
    for (const name of ['Rechercher une voiture', 'Nous contacter']) {
      const link = within(band).getByRole('link', { name });
      expect(link.className).toMatch(/whitespace-nowrap/);
    }
    // Plus de ligne de boutons côte à côte dans une colonne trop étroite
    expect(band.innerHTML).not.toMatch(/lg:flex-row/);
  });
});
