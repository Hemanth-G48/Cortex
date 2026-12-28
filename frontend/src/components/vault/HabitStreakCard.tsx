import { WeekGrid } from './WeekGrid';
import { mapLogs, toIso, type LogEntry } from '../../utils/vaultDates';
import type { Habit } from '../../services/api';
import './habit-cards.css';

interface HabitStreakCardProps {
  habit: Habit;
  logs: LogEntry[];
  /** Log today's habit (called with the habit id). */
  onLog: (habitId: number) => void;
  /** Toggle today's completion state. */
  onToggleToday: (habitId: number) => void;
}

/** Streak card: 4-week check grid, completion %, streak badge, "Completed Today" checkbox. */
export const HabitStreakCard = ({ habit, logs, onLog, onToggleToday }: HabitStreakCardProps) => {
  const completedToday = !!mapLogs(logs).get(toIso(new Date()))?.completed;
  const percent = Math.min(100, Math.round((logs.filter((l) => l.completed).length / 28) * 100));

  return (
    <div className="hm-card" data-tone={habit.color_theme}>
      <div className="hm-card-head">
        <div>
          <h3 className="hm-title">{habit.name}</h3>
          <p className="hm-muted">{percent}% completion (last 4 weeks)</p>
        </div>
        <span className="hm-badge" data-tone={habit.color_theme}>
          Streak: {habit.current_streak} day{habit.current_streak === 1 ? '' : 's'}
        </span>
      </div>

      <WeekGrid logs={logs} />

      <label className="hm-check">
        <input
          type="checkbox"
          checked={completedToday}
          onChange={() => (completedToday ? onToggleToday(habit.id) : onLog(habit.id))}
        />
        Completed Today
      </label>
    </div>
  );
};
