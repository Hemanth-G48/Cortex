import type { CSSProperties } from 'react';
import { Badge } from '../../design/ui';
import type { Goal } from '../../services/api';
import { localIso } from '../../utils/localDate';
import '../taskmanager/tasks.css';

/** Percentage bar with the number beside it, so progress is never colour alone. */
export const GoalBar = ({ goal }: { goal: Goal }) => {
  const pct = Math.max(0, Math.min(100, Math.round(goal.progress_percentage)));
  return (
    <div className="gl-bar">
      <div
        className={`tk-progress${goal.is_completed ? ' is-done' : ''}`}
        role="progressbar"
        aria-label={`${goal.title} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span className="tk-progress-fill" style={{ '--tk-pct': `${pct}%` } as CSSProperties} />
      </div>
      <span className="gl-pct">{pct}%</span>
    </div>
  );
};

/** Completed / overdue state as text. */
export const GoalStatusBadge = ({ goal }: { goal: Goal }) => {
  if (goal.is_completed) return <Badge tone="success">Completed</Badge>;
  if (goal.target_date && goal.target_date < localIso()) return <Badge tone="danger">Overdue</Badge>;
  return null;
};
