import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FhQuickActions, type FhQuickActionKind } from '../components/fitnesshub/FhQuickActions';
import { FhCreateModal } from '../components/fitnesshub/FhCreateModals';

// F-16: after Escape closes the Fitness Add Exercise dialog, focus must return to the opener.
function Harness() {
  const [kind, setKind] = useState<FhQuickActionKind | null>(null);
  return (
    <MemoryRouter>
      <FhQuickActions onCreate={setKind} />
      {kind && <FhCreateModal kind={kind} onClose={() => setKind(null)} onCreated={() => {}} />}
    </MemoryRouter>
  );
}

describe('Fitness Add Exercise dialog focus', () => {
  it('returns focus to the Add Exercise opener after Escape', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Add Exercise' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    const input = dialog.querySelector('input') as HTMLElement;
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });
});
