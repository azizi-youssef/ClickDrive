// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen, waitFor, within } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractsPanel } from './ContractsPanel';
import type { ContractPermissions } from './contracts-client';

const AGENCY = '11111111-1111-4111-8111-111111111111';
const READ_ONLY: ContractPermissions = { read: true, manage: false, generate: false, sign: false, archive: false };
const MANAGER: ContractPermissions = { read: true, manage: true, generate: true, sign: true, archive: true };

const version = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `v${n}`,
  versionNumber: n,
  fileFormat: 'DOCX',
  fileName: 'contrat.docx',
  fileSize: 120_000,
  pageCount: 3,
  changeSummary: null,
  finalizedAt: null,
  createdAt: '2028-01-01T00:00:00Z',
  isActive: false,
  ...extra,
});
const templates = [
  { id: 't1', name: 'Contrat voiture FR', vehicleType: 'CAR', language: 'fr', status: 'ACTIVE', activeVersionId: 'v1', updatedAt: '2028-01-02T00:00:00Z', versions: [version(1, { finalizedAt: '2028-01-01T00:00:00Z', isActive: true }), version(2)] },
  { id: 't2', name: 'Contrat moto', vehicleType: 'MOTORCYCLE', language: 'en', status: 'DRAFT', activeVersionId: null, updatedAt: '2028-01-03T00:00:00Z', versions: [version(1)] },
];

function stubList(data: unknown[] = templates, extra?: (url: string, init?: RequestInit) => Response | null) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return extra?.(url, init) ?? new Response(JSON.stringify({ success: true, data }), { status: 200 });
    })
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('ContractsPanel', () => {
  it('liste les modèles avec type, langue, état et versions', async () => {
    stubList();
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    expect(await screen.findByText('Contrat voiture FR')).toBeInTheDocument();
    expect(screen.getByText('Contrat moto')).toBeInTheDocument();
    expect(screen.getByText('Actif')).toBeInTheDocument();
    expect(screen.getByText('Brouillon', { selector: 'span' })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Versions du modèle Contrat voiture FR' });
    expect(within(table).getByText('v2')).toBeInTheDocument();
    expect(within(table).getByText('Active')).toBeInTheDocument();
    expect(within(table).getByText('Brouillon')).toBeInTheDocument();
  });

  it('lecture seule : aucun bouton de création, d’archivage ni de nouvelle version', async () => {
    stubList();
    render(<ContractsPanel agencyId={AGENCY} permissions={READ_ONLY} />);
    await screen.findByText('Contrat voiture FR');
    expect(screen.queryByRole('button', { name: /Nouveau modèle/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archiver' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Nouvelle version/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Abandonner' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Consulter/ }).length).toBeGreaterThan(0);
  });

  it('aucun modèle : invitation à importer', async () => {
    stubList([]);
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    expect(await screen.findByText('Aucun modèle de contrat')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Importer un modèle/ })).toBeInTheDocument();
  });

  it('erreur de chargement : message clair', async () => {
    stubList([], () => new Response(JSON.stringify({ success: false, error: 'Les modèles n’ont pas pu être chargés.' }), { status: 500 }));
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Les modèles n’ont pas pu être chargés.');
  });

  it('assistant : refuse un format inconnu et un fichier de plus de 4 Mo avant tout envoi', async () => {
    // Le navigateur filtre déjà par extension (accept) ; le contrôle du composant sert quand le filtre est contourné
    const user = userEvent.setup({ applyAccept: false });
    const calls = stubList();
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    await user.click(await screen.findByRole('button', { name: /Nouveau modèle/ }));

    const picker = screen.getByLabelText(/Document du contrat/);
    await user.upload(picker, new File(['x'], 'contrat.exe', { type: 'application/octet-stream' }));
    expect(await screen.findByText(/Format non pris en charge/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suivant' })).toBeDisabled();

    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'gros.pdf', { type: 'application/pdf' });
    await user.upload(picker, big);
    expect(await screen.findByText(/taille maximale est de 4 Mo/)).toBeInTheDocument();
    expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
  });

  it('assistant : importe avec nom, type de véhicule et langue, puis affiche l’analyse', async () => {
    const user = userEvent.setup();
    const calls = stubList(templates, (url, init) =>
      init?.method === 'POST' && url.endsWith('/templates')
        ? new Response(
            JSON.stringify({
              success: true,
              data: { templateId: 't9', versionId: 'v9', analysis: { format: 'DOCX', pageCount: 2, acroFields: [], placeholders: ['customer.full_name'], warnings: [] } },
            }),
            { status: 201 }
          )
        : null
    );
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    await user.click(await screen.findByRole('button', { name: /Nouveau modèle/ }));
    await user.upload(screen.getByLabelText(/Document du contrat/), new File(['PK'], 'contrat.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    await user.click(screen.getByRole('button', { name: 'Suivant' }));
    await user.type(screen.getByLabelText('Nom du modèle'), 'Mon contrat');
    await user.selectOptions(screen.getByLabelText('Type de véhicule'), 'MOTORCYCLE');
    await user.selectOptions(screen.getByLabelText('Langue du contrat'), 'en');
    await user.click(screen.getByRole('button', { name: /Importer et analyser/ }));

    expect(await screen.findByText('Document contrôlé et enregistré en version brouillon.')).toBeInTheDocument();
    expect(screen.getByText('{{customer.full_name}}')).toBeInTheDocument();
    const post = calls.find((call) => call.init?.method === 'POST')!;
    const form = post.init?.body as FormData;
    expect(form.get('name')).toBe('Mon contrat');
    expect(form.get('vehicleType')).toBe('MOTORCYCLE');
    expect(form.get('language')).toBe('en');
    expect((form.get('file') as File).name).toBe('contrat.docx');
    await waitFor(() => expect(post.url).toBe(`/api/agencies/${AGENCY}/contracts/templates`));
  });

  it('archivage : confirmation avant l’envoi', async () => {
    const user = userEvent.setup();
    const calls = stubList();
    render(<ContractsPanel agencyId={AGENCY} permissions={MANAGER} />);
    const card = (await screen.findByText('Contrat moto')).closest('li')!;
    await user.click(within(card).getByRole('button', { name: 'Archiver' }));
    expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith('/templates/t2/actions'))).toBe(true));
  });
});
