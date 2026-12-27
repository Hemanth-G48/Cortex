import { useState } from 'react';
import { Button } from '../../design/ui';
import { usePomodoro, type PomodoroMode } from '../../hooks/usePomodoro';
import { ProgressRing } from '../pomodoro/ProgressRing';
import { SettingsModal } from '../pomodoro/SettingsModal';
import './quest-centre.css';

interface PomodoroWidgetProps {
  /** Fired once when a running timer reaches 00:00 (used to persist sessions). */
  onComplete?: (mode: PomodoroMode, durationMinutes: number) => void;
}

/** Compact Pomodoro timer (Quest Centre side rail and the habit tracker sidebar). */
export const PomodoroWidget = ({ onComplete }: PomodoroWidgetProps = {}) => {
  const { timer, running, mode, sessionCount, settings, progress, startFocus, startBreak, startLongBreak, stop, updateSettings } =
    usePomodoro(undefined, { onComplete });
  const [showSettings, setShowSettings] = useState(false);

  const mm = String(Math.floor(timer / 60)).padStart(2, '0');
  const ss = String(timer % 60).padStart(2, '0');
  const modeLabel = mode === 'focus' ? 'Focus' : mode === 'long-break' ? 'Long break' : 'Short break';

  return (
    <section className="qc-card" aria-label="Pomodoro">
      <h2 className="qc-card-title">Pomodoro</h2>
      <div className="qc-pomodoro">
        <div className="qc-pomodoro-ring">
          <ProgressRing progress={progress} size={160} strokeWidth={8} />
          <div className="qc-pomodoro-readout">
            <div className="qc-pomodoro-time" role="timer" aria-label={`${modeLabel} timer`}>{mm}:{ss}</div>
            <div className="qc-pomodoro-mode">{modeLabel}</div>
          </div>
        </div>
        <div className="qc-pomodoro-count" data-testid="widget-session-count">Focus sessions today: {sessionCount}</div>
        <div className="qc-pomodoro-controls">
          <Button variant="primary" size="sm" onClick={startFocus} aria-pressed={running && mode === 'focus'}>{mode === 'focus' ? 'Start' : 'Focus'}</Button>
          <Button variant="secondary" size="sm" onClick={startBreak}>Short Break</Button>
          <Button variant="secondary" size="sm" onClick={startLongBreak}>Long Break</Button>
          <Button variant="ghost" size="sm" onClick={stop}>Stop</Button>
          <Button variant="ghost" size="sm" onClick={() => setShowSettings(true)} aria-label="Timer settings">Settings</Button>
        </div>
      </div>
      {showSettings && (
        <SettingsModal
          focusMinutes={settings.focusMinutes}
          breakMinutes={settings.breakMinutes}
          onSave={(s) => updateSettings(s)}
          onClose={() => setShowSettings(false)}
        />
      )}
    </section>
  );
};
