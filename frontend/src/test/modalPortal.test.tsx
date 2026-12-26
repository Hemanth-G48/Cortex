import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { Modal } from '../components/shared/Modal';

// F-01: the overlay must be portalled to document.body. Inside a transformed
// wrapper (.fade-in leaves transform on the page), position:fixed is relative
// to that wrapper, so the dialog lands below the fold. Layout on pixels is QA-only.
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <div className="fade-in" data-testid="page-wrapper">
      <button type="button" onClick={() => setOpen(true)}>open</button>
      {open && (
        <Modal title="Add course" onClose={() => setOpen(false)}>
          <input aria-label="name" />
        </Modal>
      )}
    </div>
  );
}

describe('Modal portal', () => {
  it('renders the overlay as a direct child of document.body, outside the page wrapper', () => {
    const { container } = render(<Harness />);
    fireEvent.click(document.querySelector('button') as HTMLButtonElement);

    const overlay = document.body.querySelector(':scope > .modal-overlay');
    expect(overlay).not.toBeNull();
    expect(container.querySelector('.modal-overlay')).toBeNull();
    expect(container.querySelector('[data-testid="page-wrapper"]')?.contains(overlay)).toBe(false);
  });
});
