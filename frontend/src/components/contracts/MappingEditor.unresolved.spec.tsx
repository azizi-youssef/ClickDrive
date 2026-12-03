// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render, screen } from '@/tests/setup/render';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { CONTRACT_FIELDS, FORMATS_BY_TYPE } from '@/lib/contracts/fields';
import { MappingEditor, type EditableMapping } from './MappingEditor';

function Harness({ onState }: { onState: (value: EditableMapping[]) => void }) {
  const [mappings, setMappings] = useState<EditableMapping[]>([]);
  return (
    <MappingEditor
      fileFormat="DOCX"
      fields={CONTRACT_FIELDS}
      formats={FORMATS_BY_TYPE as unknown as Record<string, never[]>}
      mappings={mappings}
      detectedPlaceholders={['agency.name', 'booking.daily_rate', 'booking.notes', '...']}
      onChange={(next) => {
        setMappings(next);
        onState(next);
      }}
    />
  );
}

describe('MappingEditor — variables du document non associées', () => {
  it('liste seulement les variables inconnues, suggère un équivalent, n’associe qu’après confirmation', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness onState={(value) => (state = value)} />);

    expect(screen.getByText('Variables du document à associer (2)')).toBeInTheDocument();
    expect(screen.getByText('{{booking.daily_rate}}')).toBeInTheDocument();
    expect(screen.getByText('{{booking.notes}}')).toBeInTheDocument();
    expect(screen.queryByText('{{agency.name}}')).toBeNull();
    expect(screen.getByText('Suggestion : Prix par jour')).toBeInTheDocument();
    expect(screen.getByText('Aucun équivalent connu')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Associer booking.notes' })).toBeDisabled();
    expect(state).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Associer booking.daily_rate' }));
    expect(state[0]).toMatchObject({ fieldKey: 'booking.daily_rate', sourcePath: 'booking.daily_price', mappingType: 'PLACEHOLDER' });
    expect(screen.getByText('Variables du document à associer (1)')).toBeInTheDocument();
  });

  it('« Associer les variables ayant un équivalent » ne touche pas celles qui n’en ont pas', async () => {
    const user = userEvent.setup();
    let state: EditableMapping[] = [];
    render(<Harness onState={(value) => (state = value)} />);

    await user.click(screen.getByRole('button', { name: 'Associer la variable ayant un équivalent' }));
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ fieldKey: 'booking.daily_rate', sourcePath: 'booking.daily_price' });
    expect(screen.getByText('Variables du document à associer (1)')).toBeInTheDocument();
    expect(screen.getByText('{{booking.notes}}')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ayant un équivalent/ })).toBeNull();
  });
});
