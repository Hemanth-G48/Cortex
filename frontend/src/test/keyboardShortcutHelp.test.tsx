import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';

const Probe = ({ onHelp }: { onHelp: () => void }) => {
  useKeyboardShortcuts({ onShortcutHelp: onHelp });
  return (
    <div>
      <input aria-label="probe field" />
      <textarea aria-label="probe notes" />
      <div aria-label="probe rich" />
    </div>
  );
};

const setup = () => {
  const onHelp = vi.fn();
  const utils = render(
    <MemoryRouter>
      <Probe onHelp={onHelp} />
    </MemoryRouter>,
  );
  return { onHelp, ...utils };
};

describe('"?" shortcut help', () => {
  it('opens when Shift is held (a US layout sends "?" with Shift)', () => {
    const { onHelp } = setup();
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });
    expect(onHelp).toHaveBeenCalledTimes(1);
  });

  it('still opens without Shift', () => {
    const { onHelp } = setup();
    fireEvent.keyDown(document.body, { key: '?' });
    expect(onHelp).toHaveBeenCalledTimes(1);
  });

  it('does not open while typing in an input (with Shift)', () => {
    const { onHelp, getByLabelText } = setup();
    const field = getByLabelText('probe field');
    field.focus();
    fireEvent.keyDown(field, { key: '?', shiftKey: true });
    expect(onHelp).not.toHaveBeenCalled();
  });

  it('does not open while typing in a textarea (without Shift)', () => {
    const { onHelp, getByLabelText } = setup();
    const notes = getByLabelText('probe notes');
    notes.focus();
    fireEvent.keyDown(notes, { key: '?' });
    expect(onHelp).not.toHaveBeenCalled();
  });

  it('does not open while typing in a contenteditable element', () => {
    const { onHelp, getByLabelText } = setup();
    const rich = getByLabelText('probe rich');
    // jsdom does not implement isContentEditable; the hook reads it, so supply it for this element.
    Object.defineProperty(rich, 'isContentEditable', { value: true });
    fireEvent.keyDown(rich, { key: '?', shiftKey: true });
    expect(onHelp).not.toHaveBeenCalled();
  });
});
