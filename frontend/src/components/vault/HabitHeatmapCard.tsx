import { Button } from '../../design/ui';
import { HeatmapGrid } from './HeatmapGrid';
import type { LogEntry } from '../../utils/vaultDates';
import type { Habit } from '../../services/api';
import './habit-cards.css';

interface HabitHeatmapCardProps {
  habit: Habit;
  /** Log entries for the past month. */
  days: LogEntry[];
  /** Mark today complete. */
  onComplete: (habitId: number) => void;
}

/** Heatmap card: 7x7 past-month grid, habit title, "Today is {date}", mark-complete button. */
export const HabitHeatmapCard = ({ habit, days, onComplete }: HabitHeatmapCardProps) => {
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

  return (
    <div className="hm-card" data-tone={habit.color_theme}>
      <div className="hm-card-head">
        <div>
          <h3 className="hm-title">{habit.name}</h3>
          <p className="hm-muted">Today is {today}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => onComplete(habit.id)}>Mark as complete</Button>
      </div>
      <HeatmapGrid logs={days} monthLabel="Last 30 days" />
    </div>
  );
};
