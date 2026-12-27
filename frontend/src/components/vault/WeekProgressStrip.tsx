import type { Task } from '../../services/api';
import { localIso } from '../../utils/localDate';
import '../taskmanager/tasks.css';

interface WeekProgressStripProps {
  /** All tasks (completed + pending) to aggregate by due date this week. */
  tasks: Task[];
}

/** Compact 7-day progress strip: completed-vs-total tasks per day (Mon..Sun). The count is written out, not just drawn. */
export const WeekProgressStrip = ({ tasks }: WeekProgressStripProps) => {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - now.getDay() + (now.getDay() === 0 ? -6 : 1));

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });

  return (
    <ul className="bd-weekstrip" aria-label="Tasks completed per day this week">
      {days.map((d) => {
        const iso = localIso(d);
        const dayTasks = tasks.filter((t) => t.due_date === iso);
        const done = dayTasks.filter((t) => t.status === 'Completed').length;
        const total = dayTasks.length;
        const pct = total === 0 ? 0 : Math.round((done / total) * 100);
        return (
          <li key={iso} className="bd-weekday">
            <span className="bd-weekday-name">{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <div className={`tk-progress${pct === 100 && total > 0 ? ' is-done' : ''}`} role="progressbar" aria-label={`${d.toLocaleDateString(undefined, { weekday: 'long' })}: ${done} of ${total} done`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <span className="tk-progress-fill" style={{ '--tk-pct': `${pct}%` } as React.CSSProperties} />
            </div>
            <span className="tk-muted">{done}/{total}</span>
          </li>
        );
      })}
    </ul>
  );
};
