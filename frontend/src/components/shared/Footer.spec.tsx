// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, within } from '@/tests/setup/render';
import { describe, expect, it, vi } from 'vitest';
import { Footer } from './Footer';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

describe('Footer — aide et contact', () => {
  it('donne un accès direct WhatsApp, Aide et Contact sans déplier de colonne (mobile)', () => {
    render(<Footer showTrust={false} />);
    const quick = screen.getByRole('region', { name: 'Aide & Contact' });
    expect(within(quick).getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', expect.stringMatching(/^https:\/\/wa\.me\/\d+/));
    expect(within(quick).getByRole('link', { name: 'Aide' })).toHaveAttribute('href', '/faq');
    expect(within(quick).getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/contact');
  });

  it('nomme la colonne « Aide & Contact » et y garde le détail (FAQ, contact, e-mail, horaires)', () => {
    render(<Footer showTrust={false} />);
    expect(screen.getByRole('heading', { name: 'Aide & Contact' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Centre d’aide & FAQ/ })).toHaveAttribute('href', '/faq');
    expect(screen.getByRole('link', { name: /Contact & support/ })).toHaveAttribute('href', '/contact');
    expect(screen.getByRole('link', { name: /@clickdrive\.ma/ })).toHaveAttribute('href', expect.stringMatching(/^mailto:/));
  });

  it('en anglais : « Help & Contact »', () => {
    render(<Footer showTrust={false} />, { locale: 'en' });
    expect(screen.getByRole('region', { name: 'Help & Contact' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Help & Contact' })).toBeInTheDocument();
  });
});
