import { lastNDays, mapLogs, toIso, type LogEntry } from '../../utils/vaultDates';
import './habit-cards.css';

interface WeekGridProps {
  /** Log entries for this habit. */
  logs: LogEntry[];
}

/**
 * Compact 4-week x 7-day grid for streak cards (colour comes from the parent's data-tone).
 * ✓ = completed log for that date, ✗ = date passed with no completed log, · = future.
 */
export const WeekGrid = ({ logs }: WeekGridProps) => {
  const days = lastNDays(28);
  const byDate = mapLogs(logs);

  // Today ISO (only first `size` days are in the past range; the last cell is today).
  const todayIndex = days.indexOf(toIso(new Date()));

  return (
    <div className="weekgrid">
      {days.map((date, i) => {
        const log = byDate.get(date);
        const isPast = i < todayIndex || (i === todayIndex && log);
        let state: 'done' | 'missed' | 'blank' = 'blank';
        if (log && log.completed) state = 'done';
        else if (isPast) state = 'missed';
        return (
          <div key={date} className={`week-cell week-cell-${state}`} data-date={date} title={date}>
            {state === 'done' ? '✓' : state === 'missed' ? '✗' : '·'}
          </div>
        );
      })}
    </div>
  );
};
