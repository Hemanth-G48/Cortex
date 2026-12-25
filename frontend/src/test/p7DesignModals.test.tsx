import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsModal } from '../components/pomodoro/SettingsModal';
import { ProjectModal } from '../components/vault/ProjectModal';
import { ScheduleBlockModal } from '../components/schedule/ScheduleBlockModal';
import { FhCreateModal } from '../components/fitnesshub/FhCreateModals';
import { FhWeeklySplit } from '../components/fitnesshub/FhWeeklySplit';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    dailyScheduleApi: { ...actual.dailyScheduleApi, list: vi.fn().mockResolvedValue([]) },
    endpoints: {
      ...actual.endpoints,
      kb: { ...actual.endpoints.kb, concepts: { ...actual.endpoints.kb.concepts, list: vi.fn().mockResolvedValue({ items: [] }) } },
      fitness: { ...actual.endpoints.fitness, weekActuals: vi.fn().mockResolvedValue({ days: [] }) },
    },
  };
});

// DS-1 (SH-01 consumers): each dialog opens as a real modal: role, Escape closes, focus moves inside.
const cases: [string, string, (onClose: () => void) => void][] = [
  ['SettingsModal', 'Timer Settings', (onClose) => {
    render(<SettingsModal focusMinutes={25} breakMinutes={5} onSave={() => {}} onClose={onClose} />);
  }],
  ['ProjectModal', 'Add New Project', (onClose) => {
    render(<ProjectModal onClose={onClose} onSaved={() => {}} />);
  }],
  ['ScheduleBlockModal', 'Add Block', (onClose) => {
    render(<ScheduleBlockModal open initial={null} date="2026-12-25" onClose={onClose} onSave={() => {}} />);
  }],
  ['FhCreateModal', 'Add Exercise', (onClose) => {
    render(<FhCreateModal kind="exercise" onClose={onClose} onCreated={() => {}} />);
  }],
  ['FhWeeklySplit log dialog', "Log Today's Workout", () => {
    render(<FhWeeklySplit week1={[]} week2={[]} workouts={[]} onWorkoutLogged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Log Today's Workout/ }));
  }],
];

describe('p7_ds1_components_use_modal_primitive', () => {
  it.each(cases)('%s is a modal dialog named by its title', async (_n, title, open) => {
    open(() => {});
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // The Modal primitive moves focus into the dialog on open.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it.each(cases)('%s closes on Escape', async (_n, title, open) => {
    const onClose = vi.fn();
    open(onClose);
    await screen.findByRole('dialog', { name: title });
    fireEvent.keyDown(document, { key: 'Escape' });
    // FhWeeklySplit owns its open state, so its dialog disappears rather than calling onClose.
    await waitFor(() => expect(onClose.mock.calls.length > 0 || screen.queryByRole('dialog') === null).toBe(true));
  });
});
