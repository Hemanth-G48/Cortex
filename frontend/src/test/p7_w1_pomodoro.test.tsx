import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ConfirmProvider } from '../design/ui';
import { MemoryRouter } from 'react-router-dom';
import { Pomodoro } from '../pages/Pomodoro';
import { endpoints } from '../services/api';

const h = vi.hoisted(() => ({
  onComplete: null as null | ((mode: string, minutes: number, startedAt: number | null) => void),
  running: false,
  stop: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('../hooks/usePomodoro', () => ({
  usePomodoro: (_a: unknown, opts?: { onComplete?: typeof h.onComplete }) => {
    h.onComplete = opts?.onComplete ?? null;
    const base = {
      timer: 1500, running: h.running, mode: 'focus', progress: 0, sessionCount: 0,
      settings: { focusMinutes: 25, breakMinutes: 5 }, stop: h.stop, updateSettings: h.updateSettings,
    };
    return new Proxy(base, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : vi.fn()) });
  },
}));
vi.mock('../utils/sounds', () => ({ playDing: vi.fn() }));
vi.mock('../components/shared/widgets/ProgressRing', () => ({ ProgressRing: () => null }));
vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => null }));

vi.mock('../services/api', () => ({
  endpoints: {
    pomodoro: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({}),
    },
    kb: {
      preferences: {
        get: vi.fn().mockResolvedValue({ session_length_mins: 25, pomodoro_break_mins: 5 }),
        update: vi.fn().mockResolvedValue({}),
      },
    },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <ConfirmProvider>
        <Pomodoro />
      </ConfirmProvider>
    </MemoryRouter>,
  );

describe('FN-15 Pomodoro failures and running session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.running = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_pomodoro_save_failure_visible', async () => {
    vi.mocked(endpoints.pomodoro.create).mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => expect(h.onComplete).not.toBeNull());
    h.onComplete!('focus', 25, Date.now());

    expect(await screen.findByRole('alert')).toHaveTextContent(/not saved/i);
  });

  it('p7_pomodoro_settings_failure_visible', async () => {
    vi.mocked(endpoints.kb.preferences.update).mockRejectedValueOnce(new Error('500'));
    renderPage();
    fireEvent.click(screen.getByText('Settings'));
    fireEvent.click(await screen.findByRole('button', { name: /save/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/not saved/i);
  });

  it('p7_pomodoro_settings_save_confirms_when_running', async () => {
    h.running = true;
    renderPage();
    fireEvent.click(screen.getByText('Settings'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    // The design-system confirm dialog replaces the native window.confirm.
    const dialog = await screen.findByRole('dialog', { name: 'Stop the running session?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop the running session?' })).not.toBeInTheDocument());
    expect(h.stop).not.toHaveBeenCalled();
    expect(endpoints.kb.preferences.update).not.toHaveBeenCalled();
  });

  it('p7_pomodoro_settings_save_stops_and_persists_when_confirmed', async () => {
    h.running = true;
    renderPage();
    fireEvent.click(screen.getByText('Settings'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop the running session?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and stop' }));

    await waitFor(() => expect(endpoints.kb.preferences.update).toHaveBeenCalledWith({ session_length_mins: 25, pomodoro_break_mins: 5 }));
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.updateSettings).toHaveBeenCalledWith({ focusMinutes: 25, breakMinutes: 5 });
  });
});
