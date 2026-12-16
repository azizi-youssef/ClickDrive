// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorView } from './ErrorView';

const pathname = vi.hoisted(() => ({ value: '/search' }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => pathname.value,
}));

beforeEach(() => {
  pathname.value = '/search';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Écran d’erreur de rendu', () => {
  it('annonce l’erreur, relance avec « Réessayer » et propose le retour à l’accueil', async () => {
    const retry = vi.fn();
    render(<ErrorView error={new Error('boom')} retry={retry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Une erreur est survenue');
    await userEvent.setup().click(screen.getByRole('button', { name: /Réessayer/ }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /Retour à l’accueil|Retour à l'accueil/ })).toHaveAttribute('href', '/');
  });

  it('affiche la référence technique (digest) quand elle existe, sans exposer le message', () => {
    const error = Object.assign(new Error('détail interne'), { digest: 'abc123' });
    render(<ErrorView error={error} retry={() => {}} />);
    expect(screen.getByText('abc123')).toBeInTheDocument();
    expect(screen.queryByText(/détail interne/)).not.toBeInTheDocument();
  });

  it('accepte une valeur levée qui n’est pas un Error', () => {
    render(<ErrorView error="texte brut" retry={() => {}} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('un seul <main> : celui d’AppShell sur les pages publiques, le sien sur agence/admin/connexion', () => {
    const { container, unmount } = render(<ErrorView error={new Error('x')} retry={() => {}} />);
    expect(container.querySelector('main')).toBeNull();
    unmount();
    pathname.value = '/admin/agencies';
    const admin = render(<ErrorView error={new Error('x')} retry={() => {}} />);
    expect(admin.container.querySelectorAll('main')).toHaveLength(1);
  });
});
