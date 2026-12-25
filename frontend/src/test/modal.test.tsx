import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Modal } from '../components/shared/Modal';

const Harness = ({ onClose = () => {} }: { onClose?: () => void }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open</button>
      {open && (
        <Modal
          title="Add course"
          onClose={() => {
            setOpen(false);
            onClose();
          }}
        >
          <input aria-label="name" />
          <button type="button">save</button>
        </Modal>
      )}
    </>
  );
};

describe('Modal', () => {
  it('p7_modal_has_dialog_role', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('open'));
    const dialog = screen.getByRole('dialog', { name: 'Add course' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
  });

  it('p7_modal_escape_closes', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByText('open'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('p7_modal_traps_focus', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('open'));
    const first = screen.getByLabelText('name');
    const last = screen.getByText('save');
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });

  it('p7_modal_returns_focus_on_close', () => {
    render(<Harness />);
    const trigger = screen.getByText('open');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(trigger).toHaveFocus();
  });

  it('p7_modal_locks_body_scroll', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('open'));
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(document.body.style.overflow).toBe('');
  });
});
