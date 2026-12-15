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

describe('Pomodoro completion logging', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    localStorage.clear();
    vi.clearAllMocks();
    h.create.mockResolvedValue({
      id: 1,
      user_id: 1,
      start_time: new Date(T0).toISOString(),
      duration_minutes: 25,
      completed: true,
      task_description: null,
      mode: 'Focus',
    });
    h.list.mockResolvedValue([]);
    h.prefsGet.mockResolvedValue({ session_length_mins: 25, pomodoro_break_mins: 5 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('posts exactly one Pomodoro session with the focus start time and never starts a micro-session', async () => {
    render(<Pomodoro />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByText('Focus 25m'));
    expect(h.create).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(25 * MINUTE);
    });

    expect(h.create).toHaveBeenCalledTimes(1);
    const payload = h.create.mock.calls[0][0];
    expect(payload).toMatchObject({
      start_time: new Date(T0).toISOString(),
      duration_minutes: 25,
      completed: true,
    });
    // Ownership is resolved server-side from current_user; the client sends none.
    expect(payload).not.toHaveProperty('user_id');
    // No fake topic-1 micro-session / mastery event.
    expect(h.sessionsStart).not.toHaveBeenCalled();
    expect(h.sessionsComplete).not.toHaveBeenCalled();
  });
});
