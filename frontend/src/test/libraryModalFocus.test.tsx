import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Modal } from '../components/kb/library/primitives';

// A dialog whose first field takes focus on mount (autoFocus), as the library dialogs do.
const Harness = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open library</button>
      {open && (
        <Modal title="Add source" onClose={() => setOpen(false)}>
          <input aria-label="source name" autoFocus />
        </Modal>
      )}
    </>
  );
};

describe('library Modal focus return', () => {
  it('returns focus to the trigger even when a child took focus on mount', () => {
    render(<Harness />);
    const trigger = screen.getByText('open library');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
