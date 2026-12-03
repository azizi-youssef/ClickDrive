// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { CONTRACT_FIELDS, FORMATS_BY_TYPE } from '@/lib/contracts/fields';
import { MappingEditor, type EditableMapping, type FileFormat } from './MappingEditor';

function Harness({ fileFormat, initial = [], readOnly = false, onState }: { fileFormat: FileFormat; initial?: EditableMapping[]; readOnly?: boolean; onState?: (value: EditableMapping[]) => void }) {
  const [mappings, setMappings] = useState(initial);
  return (
    <MappingEditor
      fileFormat={fileFormat}
      fields={CONTRACT_FIELDS}
      formats={FORMATS_BY_TYPE as unknown as Record<string, never[]>}
      mappings={mappings}
      readOnly={readOnly}
      onChange={(next) => {
        setMappings(next);
        onState?.(next);
      }}
    />
  );
}

describe('MappingEditor', () => {
  it('DOCX : ajouter un champ crée une correspondance de variable avec le format par défaut', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness fileFormat="DOCX" onState={(value) => (state = value)} />);
    await user.click(screen.getByRole('button', { name: 'Ajouter le champ Nom de l’agence' }));
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ fieldKey: 'agency.name', sourcePath: 'agency.name', mappingType: 'PLACEHOLDER', required: false, format: 'text' });
    expect(screen.getByText('{{agency.name}}')).toBeInTheDocument();
  });

  it('le même champ ajouté deux fois reçoit un identifiant distinct', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness fileFormat="DOCX" onState={(value) => (state = value)} />);
    const add = screen.getByRole('button', { name: 'Ajouter le champ Nom de l’agence' });
    await user.click(add);
    await user.click(add);
    expect(state.map((mapping) => mapping.fieldKey)).toEqual(['agency.name', 'agency.name.2']);
  });

  it('PDF positionné : position par défaut dans la page, modifiable ; aperçu des emplacements', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness fileFormat="PDF_OVERLAY" onState={(value) => (state = value)} />);
    await user.click(screen.getByRole('button', { name: 'Ajouter le champ Nom de l’agence' }));
    expect(state[0].mappingType).toBe('OVERLAY');
    expect(state[0].target).toMatchObject({ page: 1, overflow: 'error' });
    expect(screen.getByRole('img', { name: /Emplacements des champs sur la page 1/ })).toBeInTheDocument();

    const x = await screen.findByLabelText('X');
    await user.clear(x);
    await user.type(x, '120');
    expect(state[0].target.x).toBe(120);
  });

  it('retirer un champ et recherche dans la liste', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness fileFormat="DOCX" onState={(value) => (state = value)} />);
    await user.type(screen.getByLabelText('Rechercher un champ ClickDrive'), 'passeport');
    expect(screen.queryByText('Nom de l’agence')).toBeNull();
    await user.click(screen.getAllByRole('button', { name: /^Ajouter le champ/ })[0]);
    expect(state).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /^Retirer le champ/ }));
    expect(state).toHaveLength(0);
  });

  it('lecture seule : aucun bouton d’ajout ni de retrait', () => {
    render(
      <Harness
        fileFormat="DOCX"
        readOnly
        initial={[{ fieldKey: 'agency.name', sourcePath: 'agency.name', mappingType: 'PLACEHOLDER', required: false, format: 'text', target: {} }]}
      />
    );
    expect(screen.queryByRole('button', { name: /^Ajouter le champ/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Retirer le champ/ })).toBeNull();
  });
});
