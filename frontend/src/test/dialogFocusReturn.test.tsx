import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState, type ReactNode } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/shared/Toast';
import { HtHabitModal } from '../components/habittracker/HtHabitModal';
import { ShortcutModal } from '../components/ShortcutModal';
import { Modal } from '../components/shared/Modal';
import { CommandPalette } from '../components/layout/CommandPalette';
import { QuestionImportModal } from '../components/shared/practice/QuestionImportModal';
import { Drawer } from '../design/ui';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    habits: { create: vi.fn().mockResolvedValue({}) },
    search: { global: vi.fn().mockResolvedValue({ groups: {} }) },
    kb: { practice: { import: { templateUrl: '/template.csv' } } },
  },
}));

// A trigger button that mounts the dialog under test, the way the pages do.
const Harness = ({ children }: { children: (close: () => void) => ReactNode }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>trigger</button>
      {open && children(() => setOpen(false))}
    </>
  );
};

const openFromTrigger = (name: string) => {
  const trigger = screen.getByRole('button', { name: 'trigger' });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, dialog: screen.findByRole('dialog', { name }) };
};

const closeWithEscape = async (dialogName: string) => {
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: dialogName })).not.toBeInTheDocument());
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('dialog focus return', () => {
  it('HtHabitModal: Escape closes it and returns focus to the trigger', async () => {
    render(
      <ToastProvider>
        <Harness>{(close) => <HtHabitModal kind="good" onClose={close} onCreated={() => {}} />}</Harness>
      </ToastProvider>,
    );
    const { trigger, dialog } = openFromTrigger('New Good Habit');
    await dialog;
    await closeWithEscape('New Good Habit');
    expect(trigger).toHaveFocus();
  });

  it('HtHabitModal: creates a good habit from the name field (submit behaviour kept)', async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <HtHabitModal kind="good" onClose={onClose} onCreated={onCreated} />
      </ToastProvider>,
    );
    const create = screen.getByRole('button', { name: 'Create Good Habit' });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('e.g. Deep Work'), { target: { value: 'Deep Work' } });
    fireEvent.click(create);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(endpoints.habits.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Deep Work', habit_type: 'good', xp_reward: 30, user_id: 1 }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('ShortcutModal: Escape closes it and returns focus to the trigger', async () => {
    render(<Harness>{(close) => <ShortcutModal open onClose={close} />}</Harness>);
    const { trigger, dialog } = openFromTrigger('Keyboard shortcuts');
    await dialog;
    // Focus is inside the dialog when Escape is pressed (the close control).
    screen.getByRole('button', { name: 'Close' }).focus();
    await closeWithEscape('Keyboard shortcuts');
    expect(trigger).toHaveFocus();
  });

  it('CommandPalette: Ctrl+Shift+K opens it, Escape closes it and returns focus to the opener', async () => {
    render(
      <MemoryRouter>
        <button type="button">opener</button>
        <CommandPalette />
      </MemoryRouter>,
    );
    const opener = screen.getByRole('button', { name: 'opener' });
    opener.focus();
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Global search' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it('QuestionImportModal: Escape closes it and returns focus to the trigger', async () => {
    render(
      <Harness>
        {(close) => <QuestionImportModal topicId={1} onImported={() => {}} onClose={close} />}
      </Harness>,
    );
    const { trigger, dialog } = openFromTrigger('Import questions');
    await dialog;
    await closeWithEscape('Import questions');
    expect(trigger).toHaveFocus();
  });

  it('QuestionImportModal: Escape from inside the file input closes it and returns focus to the trigger', async () => {
    render(
      <Harness>
        {(close) => <QuestionImportModal topicId={1} onImported={() => {}} onClose={close} />}
      </Harness>,
    );
    const { trigger, dialog } = openFromTrigger('Import questions');
    await dialog;
    // Focus is inside the card (the file input); the keydown is dispatched to that focused element.
    const file = screen.getByLabelText('Question file');
    file.focus();
    expect(file).toHaveFocus();
    fireEvent.keyDown(file, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Import questions' })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('Modal: Escape from inside a text input closes it and returns focus to the trigger', async () => {
    render(
      <Harness>
        {(close) => (
          <Modal title="Probe dialog" onClose={close}>
            <input aria-label="Probe field" />
          </Modal>
        )}
      </Harness>,
    );
    const { trigger, dialog } = openFromTrigger('Probe dialog');
    await dialog;
    const field = screen.getByLabelText('Probe field');
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Probe dialog' })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  // D4: the calendar's event-details card (AnchoredPopover) is now the design Drawer; same invariant.
  it('Calendar event details (Drawer): Escape closes it and returns focus to the trigger', async () => {
    render(
      <Harness>
        {(close) => (
          <Drawer open title="Event details" onClose={close}>
            <button type="button">inside</button>
          </Drawer>
        )}
      </Harness>,
    );
    const { trigger, dialog } = openFromTrigger('Event details');
    await dialog;
    // Focus moved into the card (a control inside it) before Escape.
    screen.getByRole('button', { name: 'inside' }).focus();
    await closeWithEscape('Event details');
    expect(trigger).toHaveFocus();
  });
});
