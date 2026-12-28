import { Link } from 'react-router-dom';
import { Badge, Button, IconButton, Menu } from '../../design/ui';
import { Check, Ellipsis } from '../../design/icons';
import type { Habit } from '../../services/api';
import { isBad } from './habitData';
import './habits.css';

interface HabitRowProps {
  habit: Habit;
  /** Already logged today: the log button shows the done state and cannot post again (G-08). */
  done: boolean;
  /** The habit lines up with what the Second Brain says to work on today. */
  inFocus: boolean;
  busy: boolean;
  onLog: (habit: Habit) => void;
  onEdit: (habit: Habit) => void;
  onArchive: (habit: Habit) => void;
  onDelete: (habit: Habit) => void;
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/** One habit on the Today tab: log it, see its streak, open its report, edit, archive or delete it. */
export const HabitRow = ({ habit, done, inFocus, busy, onLog, onEdit, onArchive, onDelete }: HabitRowProps) => {
  const bad = isBad(habit);
  const best = Math.max(habit.longest_streak, 1);
  const atBest = habit.current_streak > 0 && habit.current_streak >= habit.longest_streak;
  const label = bad ? (done ? 'Slip logged' : 'Log a slip') : done ? 'Logged today' : 'Log today';

  return (
    <li className={`hb-row${done ? ' is-done' : ''}`}>
      <div className="hb-row-log">
        <Button
          size="sm"
          variant="secondary"
          className={`hb-log${done ? ' is-done' : ''}`}
          leadingIcon={<Check size={14} aria-hidden="true" />}
          disabled={done || busy}
          aria-label={`${label}: ${habit.name}`}
          onClick={() => onLog(habit)}
        >
          {label}
        </Button>
      </div>

      <div className="hb-row-main">
        <div className="hb-row-title">
          <h3 className="hb-name">{habit.name}</h3>
          <Badge tone="neutral" icon={false}>{habit.frequency === 'weekly' ? 'Weekly' : 'Daily'}</Badge>
          {bad && <Badge tone="warning">Habit to avoid</Badge>}
          {inFocus && <Badge tone="info">In today&apos;s focus</Badge>}
        </div>
        {habit.description && <p className="hb-desc">{habit.description}</p>}
      </div>

      <div className="hb-streak">
        <div className="hb-streak-top">
          <strong className="ds-tabular">{habit.current_streak}</strong>
          <span>day streak</span>
          {atBest && <Badge tone="success">Personal best</Badge>}
        </div>
        <progress
          className="hb-progress"
          max={best}
          value={Math.min(habit.current_streak, best)}
          aria-label={`${habit.name}: ${days(habit.current_streak)} streak, best ${days(habit.longest_streak)}`}
        />
        <span className="hb-muted ds-tabular">Best {days(habit.longest_streak)}</span>
      </div>

      <div className="hb-row-actions">
        <Link className="hb-link" to={`/habits/${habit.id}/report`} aria-label={`View report for ${habit.name}`}>Report</Link>
        <Menu
          label={`Actions for ${habit.name}`}
          placement="bottom-end"
          trigger={(t) => (
            <IconButton {...t} size="sm" aria-label={`More actions for ${habit.name}`}>
              <Ellipsis size={16} aria-hidden="true" />
            </IconButton>
          )}
          items={[
            { id: 'edit', label: 'Edit', onSelect: () => onEdit(habit) },
            { id: 'archive', label: 'Archive', onSelect: () => onArchive(habit) },
            { id: 'delete', label: 'Delete', danger: true, onSelect: () => onDelete(habit) },
          ]}
        />
      </div>
    </li>
  );
};
