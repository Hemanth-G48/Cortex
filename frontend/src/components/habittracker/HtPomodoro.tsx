import { PomodoroWidget } from '../shared/widgets/PomodoroWidget';
import { endpoints } from '../../services/api';

/**
 * Sidebar Pomodoro: reuses the shared quest-centre widget and persists a session with its mode
 * (Focus / Break) whenever a timer completes.
 */
export const HtPomodoro = () => {
  const handleComplete = async (mode: 'focus' | 'break' | 'long-break', durationMinutes: number) => {
    try {
      await endpoints.pomodoro.create({
        user_id: 1,
        start_time: new Date().toISOString(),
        duration_minutes: durationMinutes,
        completed: true,
        mode: mode === 'focus' ? 'Focus' : 'Break',
        task_description: mode === 'focus' ? 'Focus session' : 'Break session',
      });
    } catch {
      /* session persistence is best-effort: the timer itself already told the user it finished */
    }
  };

  return (
    <section className="ht-card" aria-labelledby="ht-pomo-title">
      <h2 id="ht-pomo-title" className="ds-title-card">Pomodoro Timer</h2>
      <PomodoroWidget onComplete={(mode, duration) => void handleComplete(mode, duration)} />
    </section>
  );
};
