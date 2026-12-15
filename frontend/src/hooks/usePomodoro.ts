import { useCallback, useEffect, useReducer, useRef } from 'react';

/* ── Types ── */

export interface PomodoroSettings {
  focusMinutes: number;
  breakMinutes: number;
  longBreakMinutes: number;
  sessionsBeforeLongBreak: number;
}

export type PomodoroMode = 'focus' | 'break' | 'long-break';

interface PomodoroState {
  mode: PomodoroMode;
  running: boolean;
  /** Epoch ms when the current phase ends; null while idle. This — not a
   *  tick count — drives the countdown, so the timer stays true after the
   *  page is left and reopened (and in throttled background tabs). */
  endsAt: number | null;
  /** Epoch ms when the current phase started; sent as the real focus start
   *  time when a completed focus session is logged. Persisted so leaving the
   *  page and returning keeps the original start. */
  startedAt: number | null;
  durationSeconds: number;
  /** Focus sessions finished today (persisted; resets at midnight). */
  sessionCount: number;
  /** Focus sessions finished in the current cycle toward the long break. */
  cycleFocus: number;
  todayKey: string;
  settings: PomodoroSettings;
}

type PomodoroAction =
  | { type: 'START'; mode: PomodoroMode; now: number }
  | { type: 'TICK'; now: number }
  | { type: 'STOP' }
  | { type: 'SET_SETTINGS'; settings: Partial<PomodoroSettings> };

export interface PomodoroOptions {
  /** Fired once when a running phase reaches zero (after the state update). */
  onComplete?: (
    mode: PomodoroMode,
    durationMinutes: number,
    startedAt: number | null,
  ) => void;
}

/* ── Pure helpers (exported for tests) ── */

/** Whole seconds left until `endsAt` at time `now`; never negative. */
export const remainingSeconds = (endsAt: number, now: number): number =>
  Math.max(0, Math.ceil((endsAt - now) / 1000));

/** Break that follows a finished focus session: long after the 4th. */
export const nextModeAfterFocus = (cycleFocus: number, sessionsBeforeLongBreak = 4): PomodoroMode =>
  cycleFocus + 1 >= sessionsBeforeLongBreak ? 'long-break' : 'break';

const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const modeSeconds = (mode: PomodoroMode, s: PomodoroSettings): number =>
  mode === 'focus'
    ? s.focusMinutes * 60
    : mode === 'long-break'
      ? s.longBreakMinutes * 60
      : s.breakMinutes * 60;

/* ── Reducer ── */

export const pomodoroReducer = (state: PomodoroState, action: PomodoroAction): PomodoroState => {
  switch (action.type) {
    case 'START': {
      const durationSeconds = modeSeconds(action.mode, state.settings);
      return {
        ...state,
        mode: action.mode,
        durationSeconds,
        endsAt: action.now + durationSeconds * 1000,
        startedAt: action.now,
        running: true,
        // A fresh focus after a long break starts a new cycle.
        cycleFocus: action.mode === 'focus' && state.mode === 'long-break' ? 0 : state.cycleFocus,
      };
    }
    case 'TICK': {
      if (!state.endsAt || action.now < state.endsAt) return state;
      if (state.mode !== 'focus') {
        return {
          ...state,
          running: false,
          endsAt: null,
          startedAt: null,
          mode: 'focus',
          durationSeconds: modeSeconds('focus', state.settings),
        };
      }
      const nextMode = nextModeAfterFocus(state.cycleFocus, state.settings.sessionsBeforeLongBreak);
      return {
        ...state,
        running: false,
        endsAt: null,
        mode: nextMode,
        durationSeconds: modeSeconds(nextMode, state.settings),
        sessionCount: state.sessionCount + 1,
        cycleFocus: state.cycleFocus + 1,
      };
    }
    case 'STOP':
      return {
        ...state,
        running: false,
        endsAt: null,
        startedAt: null,
        mode: 'focus',
        durationSeconds: modeSeconds('focus', state.settings),
      };
    case 'SET_SETTINGS':
      return { ...state, settings: { ...state.settings, ...action.settings } };
    default:
      return state;
  }
};

/* ── Persistence ── */

const STORAGE_KEY = 'cortex-pomodoro-state-v1';

type StoredState = Omit<PomodoroState, 'settings' | 'startedAt'> & {
  startedAt?: number | null;
};

const loadStored = (): StoredState | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredState;
    if (typeof parsed?.mode !== 'string' || typeof parsed?.durationSeconds !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
};

const createInitial = (overrides?: Partial<PomodoroSettings>): PomodoroState => {
  const settings: PomodoroSettings = {
    focusMinutes: 25,
    breakMinutes: 5,
    longBreakMinutes: 15,
    sessionsBeforeLongBreak: 4,
    ...overrides,
  };
  const stored = loadStored();
  const today = dayKey(new Date());
  const base: PomodoroState = {
    mode: 'focus',
    running: false,
    endsAt: null,
    startedAt: null,
    durationSeconds: settings.focusMinutes * 60,
    sessionCount: 0,
    cycleFocus: 0,
    todayKey: today,
    settings,
  };
  if (!stored) return base;
  // Older persisted states predate startedAt: recover it from the end time so
  // a timer already running across the upgrade still logs its real start.
  const startedAt =
    stored.startedAt ??
    (stored.running && stored.endsAt
      ? stored.endsAt - stored.durationSeconds * 1000
      : null);
  return {
    ...base,
    mode: stored.mode,
    running: stored.running,
    endsAt: stored.endsAt,
    startedAt,
    durationSeconds: stored.durationSeconds,
    // The daily counter belongs to the day it was earned in.
    sessionCount: stored.todayKey === today ? stored.sessionCount : 0,
    cycleFocus: stored.todayKey === today ? stored.cycleFocus : 0,
    todayKey: today,
  };
};

/* ── Hook ── */

export const usePomodoro = (initialSettings?: Partial<PomodoroSettings>, options?: PomodoroOptions) => {
  const [state, dispatch] = useReducer(pomodoroReducer, initialSettings, createInitial);
  const onCompleteRef = useRef(options?.onComplete);
  onCompleteRef.current = options?.onComplete;
  const wasRunningRef = useRef(state.running);
  const runningModeRef = useRef(state.mode);
  const suppressCompleteRef = useRef(false);

  // Persist across page leaves; the end time is what makes the timer honest
  // when the user comes back.
  useEffect(() => {
    try {
      const { settings: _settings, ...rest } = state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
    } catch {
      // storage unavailable (private mode, quota) — timer still runs in-memory
    }
  }, [state]);

  // A running phase that reaches zero finishes exactly once — whether the
  // tick came from the interval, a tab regaining focus, or the page being
  // reopened after the end time. Manual Stop does not count as finishing.
  useEffect(() => {
    if (state.running) {
      wasRunningRef.current = true;
      runningModeRef.current = state.mode;
      return;
    }
    if (!wasRunningRef.current) return;
    wasRunningRef.current = false;
    if (suppressCompleteRef.current) {
      suppressCompleteRef.current = false;
      return;
    }
    const finishedMode = runningModeRef.current;
    onCompleteRef.current?.(
      finishedMode,
      modeSeconds(finishedMode, state.settings) / 60,
      state.startedAt,
    );
  }, [state.running, state.mode, state.settings, state.startedAt]);

  useEffect(() => {
    if (!state.running) return;
    const iv = window.setInterval(() => dispatch({ type: 'TICK', now: Date.now() }), 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') dispatch({ type: 'TICK', now: Date.now() });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state.running]);

  const start = useCallback((mode: PomodoroMode) => {
    dispatch({ type: 'START', mode, now: Date.now() });
  }, []);
  const startFocus = useCallback(() => start('focus'), [start]);
  const startBreak = useCallback(() => start('break'), [start]);
  const startLongBreak = useCallback(() => start('long-break'), [start]);
  const stop = useCallback(() => {
    suppressCompleteRef.current = true;
    dispatch({ type: 'STOP' });
  }, []);
  const updateSettings = useCallback(
    (s: Partial<PomodoroSettings>) => dispatch({ type: 'SET_SETTINGS', settings: s }),
    [],
  );

  const timer = state.endsAt ? remainingSeconds(state.endsAt, Date.now()) : state.durationSeconds;
  const progress = state.durationSeconds > 0 ? 1 - timer / state.durationSeconds : 0;

  return {
    timer,
    running: state.running,
    mode: state.mode,
    sessionCount: state.sessionCount,
    endsAt: state.endsAt,
    startedAt: state.startedAt,
    settings: state.settings,
    progress,
    startFocus,
    startBreak,
    startLongBreak,
    stop,
    updateSettings,
  };
};
