// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgencyAccessPanel, { type AccessPanelProfile } from './AgencyAccessPanel';

const AGENCY = '5e6e9c43-c47c-483a-b57e-baf6abaf9b78';

function renderPanel(profile: AccessPanelProfile | null) {
  return render(<AgencyAccessPanel agencyId={AGENCY} agencyName="Atlas Rent" profile={profile} />);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('AgencyAccessPanel — droits affichés selon le rôle dans CETTE agence', () => {
  it('un administrateur d’agence voit le formulaire d’invitation et la liste des membres', async () => {
    renderPanel({ id: 'u-1', role: 'AGENCY_OWNER', agencyMemberships: [{ agencyId: AGENCY, role: 'agency_admin' }] });
    expect(await screen.findByLabelText('E-mail du collaborateur')).toBeTruthy();
    expect(screen.queryByText(/ne permet pas de consulter les membres/)).toBeNull();
  });

  it('un lecteur ne voit ni l’invitation ni la liste', async () => {
    renderPanel({ id: 'u-2', role: 'AGENCY_STAFF', agencyMemberships: [{ agencyId: AGENCY, role: 'viewer' }] });
    expect(await screen.findByText(/ne permet pas de consulter les membres/)).toBeTruthy();
    expect(screen.queryByLabelText('E-mail du collaborateur')).toBeNull();
  });

  it('le rôle d’une AUTRE agence ne donne aucun droit ici', async () => {
    renderPanel({ id: 'u-3', role: 'AGENCY_OWNER', agencyMemberships: [{ agencyId: 'autre-agence', role: 'agency_admin' }] });
    expect(await screen.findByText(/ne permet pas de consulter les membres/)).toBeTruthy();
  });
});

describe('AgencyAccessPanel — résilience et libellés', () => {
  it('l’échec de l’historique ne vide pas la liste des membres', async () => {
    const member = { id: 'm1', user_id: 'u9', email: 'agent@atlas.ma', full_name: 'Agent Atlas', role: 'agency_agent', status: 'ACTIVE', created_at: '2026-01-01T00:00:00Z', invited_at: null, revoked_at: null };
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('/members/audit')
        ? new Response(JSON.stringify({ success: false, error: 'Historique indisponible.' }), { status: 500 })
        : new Response(JSON.stringify({ success: true, data: [member] }), { status: 200 })
    ));
    renderPanel({ id: 'u-1', role: 'AGENCY_OWNER', agencyMemberships: [{ agencyId: AGENCY, role: 'agency_admin' }] });
    expect(await screen.findByText('Agent Atlas')).toBeTruthy();
    expect(await screen.findByText('Historique indisponible.')).toBeTruthy();
  });
});
