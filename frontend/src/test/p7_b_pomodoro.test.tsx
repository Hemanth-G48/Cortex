import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pomodoro } from '../pages/Pomodoro';

const h = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  sessionsStart: vi.fn(),
  sessionsComplete: vi.fn(),
  prefsGet: vi.fn(),
  prefsUpdate: vi.fn(),
}));

vi.mock('../services/api', () => ({
  endpoints: {
    pomodoro: { list: h.list, create: h.create },
    kb: {
      sessions: { start: h.sessionsStart, complete: h.sessionsComplete },
      preferences: { get: h.prefsGet, update: h.prefsUpdate },
    },
  },
}));

vi.mock('../components/BrainDumpWidget', () => ({
  BrainDumpWidget: () => null,
}));

const MINUTE = 60_000;
const T0 = new Date('2026-12-14T09:00:00').getTime();

describe('Pomodoro focus history and cancelled sessions (PROD-6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    localStorage.clear();
    vi.clearAllMocks();
    h.create.mockResolvedValue({ id: 1, start_time: new Date(T0).toISOString(), duration_minutes: 25, completed: true, task_description: null });
    h.list.mockResolvedValue([]);
    h.prefsGet.mockResolvedValue({ session_length_mins: 25, pomodoro_break_mins: 5 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('p7_focus_history_lists_completed_sessions', async () => {
    h.list.mockResolvedValue([
      { id: 3, start_time: new Date(T0).toISOString(), duration_minutes: 25, completed: true, task_description: 'Read chapter 4', mode: 'Focus' },
    ]);
    render(<Pomodoro />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('Read chapter 4')).toBeInTheDocument();
    expect(screen.getByText('25min')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
  });

  it('p7_cancelled_session_not_counted', async () => {
    render(<Pomodoro />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByText('Focus 25m'));
    await act(async () => {
      vi.advanceTimersByTime(10 * MINUTE);
    });
    fireEvent.click(screen.getByText('Stop'));

    // Run out the original 25 minutes: a stopped session must not be saved or counted.
    await act(async () => {
      vi.advanceTimersByTime(25 * MINUTE);
    });

    expect(h.create).not.toHaveBeenCalled();
    expect(screen.getByText(/Focus sessions today: 0/)).toBeInTheDocument();
  });
});
