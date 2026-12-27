import { Link } from 'react-router-dom';
import { Button, cx } from '../../design/ui';
import type { CalendarTask } from '../../services/api';
import { localIso } from '../../utils/localDate';
import '../taskmanager/tasks.css';

interface CalendarDayCol {
  date: string;
  label?: string;
  tasks: CalendarTask[];
}

interface WeeklyCalendarRowProps {
  /** Seven day columns (Mon..Sun) with tasks plotted per date. */
  days: CalendarDayCol[];
  onComplete: (taskId: number) => void;
}

/** 7-day strip: day columns with task chips and a per-task complete action. Today is marked in words as well as colour. */
export const WeeklyCalendarRow = ({ days, onComplete }: WeeklyCalendarRowProps) => {
  const todayIso = localIso();
  return (
    <ol className="bd-week" aria-label="Tasks this week">
      {days.map((day) => {
        const isToday = day.date === todayIso;
        return (
          <li key={day.date} className={cx('bd-day', isToday && 'is-today')} aria-current={isToday ? 'date' : undefined}>
            <div className="bd-day-label">
              {day.label ?? day.date}
              {isToday && <span className="bd-day-today"> · Today</span>}
            </div>
            <ul className="bd-day-tasks">
              {day.tasks.map((task) => {
                const done = task.status === 'Completed';
                return (
                  <li key={task.id} className={cx('bd-chip', done && 'is-done')}>
                    <span className="bd-chip-title">{task.title}</span>
                    {!done && (
                      <Button variant="ghost" size="sm" aria-label={`Mark ${task.title} as completed`} onClick={() => onComplete(task.id)}>
                        Mark as comp.
                      </Button>
                    )}
                    {done && <span className="tk-muted">Done</span>}
                  </li>
                );
              })}
              {day.tasks.length === 0 && <li className="tk-muted">No tasks</li>}
            </ul>
          </li>
        );
      })}
      <li className="bd-week-link"><Link to="/calendar" className="ds-btn ds-btn-ghost ds-btn-sm">Open calendar</Link></li>
    </ol>
  );
};
