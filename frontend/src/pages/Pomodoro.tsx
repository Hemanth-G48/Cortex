import { useCallback, useEffect, useRef, useState } from 'react';
import { endpoints } from '../services/api';
import type { PomodoroSession } from '../services/api';
import { usePomodoro } from '../hooks/usePomodoro';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { Badge, Button, EmptyState, ErrorState, Table, useConfirm, type Column } from '../design/ui';
import { ProgressRing } from '../components/pomodoro/ProgressRing';
import { SettingsModal } from '../components/pomodoro/SettingsModal';
import { BrainDumpWidget } from '../components/BrainDumpWidget';
import { friendlyError, loadError } from '../components/dashboard/dashUtils';
import { playDing } from '../utils/sounds';
import '../components/dashboard/dash.css';

const SESSIONS_KEY = ['pomodoro', 'sessions'] as const;

const formatTime = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

const columns: Column<PomodoroSession>[] = [
  { id: 'task', header: 'Task', cell: (s) => s.task_description ?? '—' },
  { id: 'duration', header: 'Duration', cell: (s) => `${s.duration_minutes}min` },
  {
    id: 'status',
    header: 'Status',
    cell: (s) => <Badge tone={s.completed ? 'success' : 'warning'}>{s.completed ? 'Done' : 'Interrupted'}</Badge>,
  },
];

export const Pomodoro = () => {
  const confirm = useConfirm();
  const sessions = useRequest(SESSIONS_KEY, () => endpoints.pomodoro.list());
  const [showSettings, setShowSettings] = useState(false);
  const [pomError, setPomError] = useState<string | null>(null);

  // Writes: only a saved record counts. Errors toast with the server's message and show inline.
  const saveSession = useMutation(
    (v: { start_time: string; duration_minutes: number }) => endpoints.pomodoro.create({ ...v, completed: true }),
    { invalidate: [SESSIONS_KEY], error: 'This focus session was not saved' },
  );
  const savePrefs = useMutation(
    (s: { focusMinutes: number; breakMinutes: number }) =>
      endpoints.kb.preferences.update({ session_length_mins: s.focusMinutes, pomodoro_break_mins: s.breakMinutes }),
    { success: 'Timer settings saved', error: 'Timer settings were not saved to your profile' },
  );
  const saveRef = useRef(saveSession.mutate);
  saveRef.current = saveSession.mutate;

  // The hook owns the clock: it stores the phase end time, so the countdown
  // stays correct across page leaves and throttled background tabs, and a
  // finished focus session is counted and offered its break exactly once.
  const handleComplete = useCallback(
    (mode: 'focus' | 'break' | 'long-break', durationMinutes: number, startedAt: number | null) => {
      if (mode !== 'focus') return;
      playDing('break');
      // Log exactly one completed focus record with the real focus start time.
      // Mastery/XP belong to real vault sessions only; a Pomodoro must not
      // fabricate a topic-1 micro-session or double-count focus time.
      void saveRef.current({
        start_time: new Date(startedAt ?? Date.now() - durationMinutes * 60_000).toISOString(),
        duration_minutes: durationMinutes,
      }).then((res) => {
        setPomError(res.ok ? null : `This focus session was not saved, so it is not counted. ${friendlyError(res.error)}`);
      });
    },
    [],
  );
  const pom = usePomodoro(undefined, { onComplete: handleComplete });

  // Defect #58: hydrate the timer from the user's stored preferences so the
  // durations follow the user (and survive reloads) instead of living only in
  // reducer state. Best-effort: an offline profile keeps the defaults.
  useEffect(() => {
    endpoints.kb.preferences
      .get()
      .then((p) => {
        pom.updateSettings({
          focusMinutes: p.session_length_mins,
          breakMinutes: p.pomodoro_break_mins,
        });
      })
      .catch(() => {
        /* best-effort: keep the default durations */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate once on mount
  }, []);

  // Defect #58: persist the chosen durations server-side (kb/preferences.py) so
  // they are the user's settings, not in-memory state.
  const handleSaveSettings = async (s: { focusMinutes: number; breakMinutes: number }) => {
    // Saving durations stops the running session, so ask first.
    if (pom.running) {
      const ok = await confirm({
        title: 'Stop the running session?',
        message: 'Saving new durations stops the running session.',
        confirmLabel: 'Save and stop',
        tone: 'danger',
      });
      if (!ok) return;
    }
    pom.updateSettings(s);
    pom.stop();
    const res = await savePrefs.mutate(s);
    setPomError(res.ok ? null : `Timer settings were not saved to your profile. ${friendlyError(res.error)}`);
  };

  const modeLabel = pom.mode === 'focus' ? 'Focus' : pom.mode === 'long-break' ? 'Long break' : 'Break';
  const history = sessions.data ?? [];

  return (
    <div className="md-stack">
      {pomError && (
        <p role="alert" className="md-note is-error">
          {pomError}
        </p>
      )}
      <div className="md-focus-grid">
        <section className="md-card" aria-label="Timer">
          <div className="md-timer">
            <div className={`md-ring${pom.mode === 'focus' ? '' : ' is-break'}`}>
              <ProgressRing progress={pom.progress} size={220} strokeWidth={8} />
              <div className="md-ring-center">
                <div className="md-ring-time">{formatTime(pom.timer)}</div>
                <div className="md-ring-mode">{modeLabel}</div>
              </div>
            </div>

            <div className="md-meta" data-testid="pomodoro-session-count">
              Focus sessions today: {pom.sessionCount}
            </div>

            <div className="md-timer-actions">
              {!pom.running ? (
                <>
                  <Button variant="primary" onClick={pom.startFocus}>Focus {pom.settings.focusMinutes}m</Button>
                  <Button variant="secondary" onClick={pom.mode === 'long-break' ? pom.startLongBreak : pom.startBreak}>
                    {pom.mode === 'long-break' ? `Long Break ${pom.settings.longBreakMinutes}m` : `Break ${pom.settings.breakMinutes}m`}
                  </Button>
                </>
              ) : (
                <Button variant="secondary" onClick={pom.stop}>Stop</Button>
              )}
              <Button variant="ghost" onClick={() => setShowSettings(true)}>Settings</Button>
            </div>
          </div>
        </section>

        <div className="md-col">
          <section className="md-card" aria-label="Brain dump">
            <div className="md-card-head">
              <h2 className="md-card-title">Brain Dump</h2>
            </div>
            <BrainDumpWidget />
          </section>

          <section className="md-card" aria-label="Session history">
            <div className="md-card-head">
              <h2 className="md-card-title">Session History</h2>
            </div>
            {sessions.status === 'error' && sessions.data === undefined ? (
              <ErrorState
                compact
                title="Could not load your sessions"
                message={loadError(sessions.error, 'Try again.').text}
                onRetry={sessions.reload}
                retrying={sessions.isFetching}
              />
            ) : (
              <Table
                caption="Recent focus sessions"
                columns={columns}
                rows={history.slice(0, 10)}
                rowKey={(s) => s.id}
                loading={sessions.data === undefined}
                loadingRows={3}
                empty={<EmptyState compact title="No focus sessions yet" description="Finish a focus block and it is logged here." />}
              />
            )}
          </section>
        </div>
      </div>

      {showSettings && (
        <SettingsModal
          focusMinutes={pom.settings.focusMinutes}
          breakMinutes={pom.settings.breakMinutes}
          onSave={(s) => void handleSaveSettings(s)}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
};
