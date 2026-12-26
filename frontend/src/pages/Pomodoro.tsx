import { useCallback, useEffect, useState } from 'react';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import type { PomodoroSession } from '../services/api';
import { usePomodoro } from '../hooks/usePomodoro';
import { ProgressRing } from '../components/pomodoro/ProgressRing';
import { SettingsModal } from '../components/pomodoro/SettingsModal';
import { BrainDumpWidget } from '../components/BrainDumpWidget';
import { playDing } from '../utils/sounds';

export const Pomodoro = () => {
  const [sessions, setSessions] = useState<PomodoroSession[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [pomError, setPomError] = useState<string | null>(null);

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
      endpoints.pomodoro
        .create({
          start_time: new Date(startedAt ?? Date.now() - durationMinutes * 60_000).toISOString(),
          duration_minutes: durationMinutes,
          completed: true,
        })
        // Only a saved record counts; a failed list refresh does not undo the save.
        .then(() => endpoints.pomodoro.list().then(setSessions).catch(() => {}))
        .catch(() => setPomError('This focus session was not saved, so it is not counted. Try again.'));
    },
    [],
  );
  const pom = usePomodoro(undefined, { onComplete: handleComplete });

  useEffect(() => {
    endpoints.pomodoro.list().then(setSessions).catch(() => {});
  }, []);

  // Defect #58: hydrate the timer from the user's stored preferences so the
  // durations follow the user (and survive reloads) instead of living only in
  // reducer state. Best-effort — an offline profile keeps the defaults.
  useEffect(() => {
    endpoints.kb.preferences
      .get()
      .then((p) => {
        pom.updateSettings({
          focusMinutes: p.session_length_mins,
          breakMinutes: p.pomodoro_break_mins,
        });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate once on mount
  }, []);

  const formatTime = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  const timerColor = pom.mode === 'focus' ? 'var(--accent)' : 'var(--success)';

  // Defect #58: persist the chosen durations server-side (kb/preferences.py) so
  // they are the user's settings, not in-memory state.
  const handleSaveSettings = (s: { focusMinutes: number; breakMinutes: number }) => {
    // Saving durations stops the running session, so ask first.
    if (pom.running && !window.confirm('Saving new durations stops the running session. Continue?')) return;
    pom.updateSettings(s);
    pom.stop();
    endpoints.kb.preferences
      .update({ session_length_mins: s.focusMinutes, pomodoro_break_mins: s.breakMinutes })
      .catch(() => setPomError('Timer settings were not saved to your profile. Try again.'));
  };

  return (
    <div>
      <Header title="Pomodoro Timer" />
      {pomError && (
        <div role="alert" className="notice notice-error" style={{ marginBottom: 12 }}>
          {pomError}
        </div>
      )}
      <div className="pomodoro-center">
        <div className="pomodoro-ring-container">
          <ProgressRing progress={pom.progress} size={220} strokeWidth={8} color={timerColor} />
          <div className="pomodoro-time" style={{ color: timerColor }}>
            {formatTime(pom.timer)}
          </div>
          <div className="pomodoro-mode-label">{pom.mode === 'focus' ? 'FOCUS' : pom.mode === 'long-break' ? 'LONG BREAK' : 'BREAK'}</div>
        </div>

        <div className="pomodoro-session-count" data-testid="pomodoro-session-count">
          Focus sessions today: {pom.sessionCount}
        </div>

        <div className="pomodoro-controls">
          {!pom.running ? (
            <>
              <button className="badge badge-danger" style={{ cursor: 'pointer', border: 'none', padding: '0.5rem 1.25rem', fontSize: '0.9rem' }} onClick={pom.startFocus}>Focus {pom.settings.focusMinutes}m</button>
              <button className="badge badge-success" style={{ cursor: 'pointer', border: 'none', padding: '0.5rem 1.25rem', fontSize: '0.9rem' }} onClick={pom.mode === 'long-break' ? pom.startLongBreak : pom.startBreak}>
                {pom.mode === 'long-break' ? `Long Break ${pom.settings.longBreakMinutes}m` : `Break ${pom.settings.breakMinutes}m`}
              </button>
            </>
          ) : (
            <button className="badge badge-warning" style={{ cursor: 'pointer', border: 'none', padding: '0.5rem 1.25rem', fontSize: '0.9rem' }} onClick={pom.stop}>Stop</button>
          )}
          <button className="badge badge-info" style={{ cursor: 'pointer', border: 'none', padding: '0.5rem 1.25rem', fontSize: '0.9rem' }} onClick={() => setShowSettings(true)}>Settings</button>
        </div>
      </div>

      <div className="page-section" style={{ marginTop: '2rem' }}>
        <h2>Brain Dump</h2>
        <BrainDumpWidget />
      </div>

      <div className="page-section">
        <h2>Session History</h2>
        <div className="card">
          <table className="data-table">
            <thead><tr><th>Task</th><th>Duration</th><th>Status</th></tr></thead>
            <tbody>
              {sessions.slice(0, 10).map((s) => (
                <tr key={s.id}>
                  <td>{s.task_description ?? '—'}</td>
                  <td>{s.duration_minutes}min</td>
                  <td><span className={`badge badge-${s.completed ? 'success' : 'warning'}`}>{s.completed ? 'Done' : 'Interrupted'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showSettings && (
        <SettingsModal
          focusMinutes={pom.settings.focusMinutes}
          breakMinutes={pom.settings.breakMinutes}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
};
