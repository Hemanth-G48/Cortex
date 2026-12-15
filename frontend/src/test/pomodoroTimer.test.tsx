import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nextModeAfterFocus,
  remainingSeconds,
  usePomodoro,
} from '../hooks/usePomodoro';

const MINUTE = 60_000;
const T0 = new Date('2026-12-14T09:00:00').getTime();

function storedState() {
  const raw = localStorage.getItem('cortex-pomodoro-state-v1');
  return raw ? JSON.parse(raw) : null;
}

describe('pomodoro end-time math', () => {
  it('derives remaining seconds from the end time, not tick counts', () => {
    const endsAt = T0 + 25 * MINUTE;
    expect(remainingSeconds(endsAt, T0)).toBe(25 * 60);
    expect(remainingSeconds(endsAt, T0 + 10 * MINUTE)).toBe(15 * 60);
    expect(remainingSeconds(endsAt, T0 + 25 * MINUTE)).toBe(0);
    expect(remainingSeconds(endsAt, T0 + 40 * MINUTE)).toBe(0);
  });

  it('keeps counting while the page is left and restores the remaining time on return', () => {
    vi.setSystemTime(T0);
    const first = renderHook(() => usePomodoro());
    act(() => first.result.current.startFocus());
    expect(first.result.current.running).toBe(true);
    expect(first.result.current.timer).toBe(25 * 60);
    expect(storedState()?.endsAt).toBe(T0 + 25 * MINUTE);
    expect(storedState()?.startedAt).toBe(T0);
    first.unmount();

    // Ten minutes pass with the page gone; the end time has not moved.
    vi.setSystemTime(T0 + 10 * MINUTE);
    const second = renderHook(() => usePomodoro());
    expect(second.result.current.running).toBe(true);
    expect(second.result.current.mode).toBe('focus');
    expect(second.result.current.timer).toBe(15 * 60);
    second.unmount();
  });
});

describe('pomodoro sequence', () => {
  it('offers a short break after focus sessions 1-3 and a long break after the 4th', () => {
    expect(nextModeAfterFocus(0)).toBe('break');
    expect(nextModeAfterFocus(1)).toBe('break');
    expect(nextModeAfterFocus(2)).toBe('break');
    expect(nextModeAfterFocus(3)).toBe('long-break');
  });
});

describe('usePomodoro', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function finishCurrentPhase(hook: { result: { current: ReturnType<typeof usePomodoro> } }) {
    act(() => {
      vi.advanceTimersByTime(30 * MINUTE);
    });
    expect(hook.result.current.running).toBe(false);
  }

  it('counts finished focus sessions for today and persists the count', () => {
    const onComplete = vi.fn();
    const hook = renderHook(() => usePomodoro(undefined, { onComplete }));
    expect(hook.result.current.sessionCount).toBe(0);

    act(() => hook.result.current.startFocus());
    finishCurrentPhase(hook);

    expect(hook.result.current.sessionCount).toBe(1);
    expect(hook.result.current.mode).toBe('break');
    expect(onComplete).toHaveBeenCalledWith('focus', 25, T0);
    expect(storedState()?.sessionCount).toBe(1);
    hook.unmount();

    // The count survives leaving and returning the same day.
    const again = renderHook(() => usePomodoro(undefined, { onComplete }));
    expect(again.result.current.sessionCount).toBe(1);
    again.unmount();
  });

  it('loads the long break after the fourth finished focus session', () => {
    const hook = renderHook(() => usePomodoro());

    for (let session = 1; session <= 4; session += 1) {
      act(() => hook.result.current.startFocus());
      finishCurrentPhase(hook);
      if (session < 4) {
        expect(hook.result.current.mode).toBe('break');
        expect(hook.result.current.timer).toBe(5 * 60);
      }
    }

    expect(hook.result.current.sessionCount).toBe(4);
    expect(hook.result.current.mode).toBe('long-break');
    expect(hook.result.current.timer).toBe(15 * 60);
    hook.unmount();
  });

  it('resets the daily count on a new day', () => {
    localStorage.setItem(
      'cortex-pomodoro-state-v1',
      JSON.stringify({
        mode: 'focus',
        running: false,
        endsAt: null,
        durationSeconds: 25 * 60,
        sessionCount: 7,
        cycleFocus: 3,
        todayKey: '2026-12-13',
      }),
    );
    const hook = renderHook(() => usePomodoro());
    expect(hook.result.current.sessionCount).toBe(0);
    hook.unmount();
  });
});
