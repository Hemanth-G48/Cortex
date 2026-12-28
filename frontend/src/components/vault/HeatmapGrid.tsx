import { lastNDays, mapLogs, type LogEntry } from '../../utils/vaultDates';
import './habit-cards.css';

interface HeatmapGridProps {
  /** Log entries for this habit. */
  logs: LogEntry[];
  /** Optional label shown above the grid, e.g. "Last 30 days". */
  monthLabel?: string;
}

/** Map a log count to an intensity level 0..5 (0 = empty). */
function intensityLevel(count = 0): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  if (count <= 7) return 4;
  return 5;
}

/**
 * 7x7 block heatmap for a single habit's past month (colour comes from the parent's data-tone).
 * Each cell is one day; filled when a log for that date has completed=true, darker for more logs.
 */
export const HeatmapGrid = ({ logs, monthLabel }: HeatmapGridProps) => {
  const days = lastNDays(49);
  const byDate = mapLogs(logs);
  const logged = days.filter((d) => byDate.get(d)?.completed).length;

  return (
    <div className="heatmap">
      {monthLabel && <div className="heatmap-label hm-muted">{monthLabel}</div>}
      <div className="heatmap-grid" role="img" aria-label={`${monthLabel ?? 'Heatmap'}: ${logged} logged day${logged === 1 ? '' : 's'}`}>
        {days.map((date) => {
          const log = byDate.get(date);
          const active = Boolean(log && log.completed);
          return (
            <div
              key={date}
              className={active ? `heat-cell heat-cell-active heat-cell-${intensityLevel(log?.count ?? 0)}` : 'heat-cell heat-cell-empty'}
              data-date={date}
              data-count={log?.count ?? 0}
              title={date}
            />
          );
        })}
      </div>
    </div>
  );
};
