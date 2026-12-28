import type { DailyLogStats, LifePlannerSummary } from '../../services/api';
import { SectionHeader } from '../../design/ui';
import './life.css';

interface DailyLogWidgetProps {
  summary: LifePlannerSummary;
  stats: DailyLogStats;
}

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m focused`;
  return `${h}h ${m.toString().padStart(2, '0')}m focused`;
}

function weekNumber(d: Date): number {
  const oneJan = new Date(d.getFullYear(), 0, 1);
  const days = Math.floor((d.getTime() - oneJan.getTime()) / 86400000);
  return Math.ceil((days + oneJan.getDay() + 1) / 7);
}

const Progress = ({ label, value }: { label: string; value: number }) => (
  <div className="lf-progress-row">
    <span className="lf-progress-label">{label}</span>
    <progress className="lf-progress" max={100} value={value} aria-label={`${label} progress`} />
    <span className="lf-progress-value ds-tabular">{value}%</span>
  </div>
);

/** Planner rail card: date, week, focused time today, streaks and how far through the year, month and week it is. */
export const DailyLogWidget = ({ summary, stats }: DailyLogWidgetProps) => {
  const today = new Date();
  const yearProgress = Math.round(((today.getMonth() * 30.4 + today.getDate()) / 365) * 100);
  const monthProgress = stats.days_in_month > 0 ? Math.round((today.getDate() / stats.days_in_month) * 100) : 0;
  const weekProgress = Math.round((((today.getDay() + 6) % 7 + 1) / 7) * 100);
  const streak = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

  return (
    <section className="lf-panel lf-daily" aria-label="Daily log">
      <SectionHeader title="Daily log" level={2} />
      <p className="lf-focus ds-tabular">{formatMinutes(summary.daily_log_today.time_focused)}</p>
      <dl className="lf-facts">
        <div><dt>Today</dt><dd>{today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</dd></div>
        <div><dt>Week</dt><dd>Week {weekNumber(today)}</dd></div>
        <div><dt>Current streak</dt><dd>{streak(summary.current_streak)}</dd></div>
        <div><dt>Longest streak</dt><dd>{streak(summary.longest_streak)}</dd></div>
      </dl>
      <div className="lf-progress-list">
        <Progress label="Year" value={yearProgress} />
        <Progress label="Month" value={monthProgress} />
        <Progress label="Week" value={weekProgress} />
      </div>
    </section>
  );
};
