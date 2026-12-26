import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import { Modal } from '../components/shared/Modal';

// Opens the dialog from an async continuation, the way the Skills export does (a non-urgent commit).
const AsyncOpen = ({ onClose }: { onClose: () => void }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { void Promise.resolve().then(() => setOpen(true)); }}>open</button>
      {open && (
        <Modal title="Async dialog" onClose={onClose}>
          <p>body</p>
        </Modal>
      )}
    </>
  );
};

describe('Modal Escape while the dialog is opening (DS-1 race)', () => {
  it('closes on an Escape pressed in the same commit that mounts the dialog', async () => {
    const onClose = vi.fn();
    render(<AsyncOpen onClose={onClose} />);
    // A MutationObserver callback runs after the commit inserts the dialog and before any passive effect.
    const observer = new MutationObserver(() => {
      if (screen.queryByRole('dialog')) fireEvent.keyDown(document, { key: 'Escape' });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    await screen.findByRole('dialog', { name: 'Async dialog' });
    observer.disconnect();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape pressed right after the dialog is found', async () => {
    const onClose = vi.fn();
    render(<AsyncOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    await screen.findByRole('dialog', { name: 'Async dialog' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
