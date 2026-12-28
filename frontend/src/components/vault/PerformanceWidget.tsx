import './performance.css';
import { plural } from '../../utils/insights';

interface StreakPoint {
  date: string;
  streak_length: number;
}

interface PerformanceWidgetProps {
  /** Current date label, e.g. "Tue, Jul 31". */
  date: string;
  /** Overdue tasks count for the badge. */
  overdueTasks: number;
  /** "You have N tasks overdue last week". null = not reported; shown as not available, never as 0. */
  overdueLastWeek: number | null;
  /** Last month's streak graph for the mini line chart (UX #5). */
  streakGraph?: StreakPoint[];
}

/** Small inline SVG line chart of streak lengths over the past 30 days. Colours come from chart tokens via CSS. */
const StreakLineGraph = ({ data }: { data: StreakPoint[] }) => {
  if (!data || data.length < 2) return null;

  const W = 220;
  const H = 48;
  const pad = 4;
  const max = Math.max(1, ...data.map((d) => d.streak_length));
  const step = (W - pad * 2) / (data.length - 1);
  const points = data.map((d, i) => `${pad + i * step},${H - pad - (d.streak_length / max) * (H - pad * 2)}`);
  const path = `M${points.join(' L')}`;
  const area = `${path} L${W - pad},${H - pad} L${pad},${H - pad} Z`;

  return (
    <svg className="bd-streak" width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Last month streak trend, peak ${plural(max, 'day')}`} preserveAspectRatio="none">
      <path className="bd-streak-area" d={area} />
      <path className="bd-streak-line" d={path} />
    </svg>
  );
};

/** Board summary card: date, overdue counts (in words), streak mini-chart. */
export const PerformanceWidget = ({ date, overdueTasks, overdueLastWeek, streakGraph }: PerformanceWidgetProps) => (
  <div className="pw-panel bd-summary">
    <div className="bd-summary-head">
      <div>
        <div className="pw-muted">{date}</div>
        <div className="bd-summary-title">Good day! Here is where you stand.</div>
      </div>
      {overdueTasks > 0
        ? <span className="ds-badge ds-badge-danger ds-badge-subtle">Overdue Tasks: {overdueTasks}</span>
        : <span className="ds-badge ds-badge-success ds-badge-subtle">No overdue tasks</span>}
    </div>
    <div className="pw-muted">
      {overdueLastWeek == null
        ? 'Tasks overdue last week: not available'
        : `You have ${plural(overdueLastWeek, 'task')} overdue last week`}
    </div>
    <StreakLineGraph data={streakGraph ?? []} />
  </div>
);
