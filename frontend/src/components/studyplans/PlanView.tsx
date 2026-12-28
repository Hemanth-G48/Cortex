import type { StudyPlanWeek } from '../../services/api';
import { Badge } from '../../design/ui';

/** Read-only week cards. Used for saved plans and for the offline sample preview. */
export const PlanWeeks = ({ weeks, label }: { weeks: StudyPlanWeek[]; label: string }) => (
  <ol className="sp-weeks" aria-label={label}>
    {weeks.map((w, i) => (
      <li key={`${w.week}-${i}`} className="sp-week">
        <div className="sp-week-head">
          <Badge variant="outline" tone="primary" icon={false}>Week {w.week}</Badge>
          {w.hours_estimate ? <span className="sp-plan-meta">about {w.hours_estimate} h</span> : null}
        </div>
        <h3 className="sp-week-topic">{w.topic || 'Untitled week'}</h3>
        {w.tasks.length === 0 ? (
          <p className="sp-empty-week">No tasks in this week.</p>
        ) : (
          <ul className="sp-tasks">
            {w.tasks.map((t, j) => <li key={j} className="sp-task">{t}</li>)}
          </ul>
        )}
      </li>
    ))}
  </ol>
);
