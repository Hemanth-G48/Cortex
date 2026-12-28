import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Checkbox, SectionHeader } from '../../design/ui';
import type { LifePlannerEvent, Reminder, Task } from '../../services/api';
import { formatTime } from '../../utils/formatters';
import './life.css';

interface QuickTaskManagerProps {
  reminders: Reminder[];
  todos: Task[];
  events: LifePlannerEvent[];
  onToggleReminder: (r: Reminder) => void;
  onToggleTodo: (t: Task) => void;
  onToggleEvent: (e: LifePlannerEvent) => void;
}

const LIMIT = 5;

interface CardProps {
  title: string;
  empty: string;
  total: number;
  more?: { to: string; label: string };
  children: ReactNode;
}

const Card = ({ title, empty, total, more, children }: CardProps) => (
  <section className="lf-panel lf-quick" aria-label={title}>
    <SectionHeader title={title} level={3} />
    {total === 0 ? <p className="lf-muted">{empty}</p> : <ul className="lf-check-list">{children}</ul>}
    {more && total > LIMIT && <Link className="lf-more" to={more.to}>{more.label} ({total - LIMIT} more)</Link>}
  </section>
);

/** Middle row: three cards (reminders, tasks, today's events), each item a checkbox that writes through. */
export const QuickTaskManager = ({ reminders, todos, events, onToggleReminder, onToggleTodo, onToggleEvent }: QuickTaskManagerProps) => (
  <div className="lf-quick-row">
    <Card title="Reminders" empty="No reminders" total={reminders.length}>
      {reminders.slice(0, LIMIT).map((r) => (
        <li key={r.id}>
          <Checkbox
            label={r.title}
            description={r.time ? `at ${formatTime(r.time)}` : undefined}
            checked={r.is_completed}
            onChange={() => onToggleReminder(r)}
          />
        </li>
      ))}
    </Card>
    <Card title="To-do" empty="No tasks" total={todos.length} more={{ to: '/tasks', label: 'All tasks' }}>
      {todos.slice(0, LIMIT).map((t) => (
        <li key={t.id}>
          <Checkbox label={t.title} checked={t.status === 'Completed'} onChange={() => onToggleTodo(t)} />
        </li>
      ))}
    </Card>
    <Card title="Today's events" empty="No events today" total={events.length} more={{ to: '/calendar', label: 'Calendar' }}>
      {events.slice(0, LIMIT).map((e) => (
        <li key={e.id}>
          <Checkbox
            label={e.title}
            description={[e.time ? formatTime(e.time) : null, e.location].filter(Boolean).join(' · ') || undefined}
            checked={e.is_completed}
            onChange={() => onToggleEvent(e)}
          />
        </li>
      ))}
    </Card>
  </div>
);
