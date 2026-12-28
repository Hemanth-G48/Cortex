import type { CSSProperties } from 'react';
import type { HeatmapDay } from '../../services/api';
import { mondayKey, plural, weekdayIndex } from '../../utils/insights';
import '../shared/insights.css';

interface StudyHeatmapProps {
  days: HeatmapDay[];
  /** ISO dates with a habit log (GET /habit-logs/calendar) — defect #68. */
  habitDays?: Set<string>;
  /** ISO dates with a vault daily note (GET /api/kb/daily-notes) — defect #68. */
  noteDays?: Set<string>;
}

/** Five steps of the same hue; the legend and the tooltip carry the numbers, so colour is never the only signal. */
const level = (minutes: number) => (minutes <= 0 ? 0 : minutes < 25 ? 1 : minutes < 50 ? 2 : minutes < 100 ? 3 : 4);

const parse = (iso: string) => new Date(`${iso}T00:00:00`);

/**
 * Focus heatmap: one column per week (Monday first), one row per weekday, shaded by that day's focus minutes.
 * A dot marks a habit log, a ring a vault daily note. Pure presentation: no scrolling, the columns shrink to fit.
 */
export const StudyHeatmap = ({ days, habitDays, noteDays }: StudyHeatmapProps) => {
  if (days.length === 0) return <p className="ig-muted ig-small">No focus data yet.</p>;

  const weeks = new Map<string, (HeatmapDay | null)[]>();
  for (const d of days) {
    const key = mondayKey(d.date);
    if (!weeks.has(key)) weeks.set(key, Array.from({ length: 7 }, () => null));
    weeks.get(key)![weekdayIndex(d.date)] = d;
  }
  const columns = [...weeks.entries()];
  const totalMinutes = days.reduce((s, d) => s + d.minutes, 0);
  const activeDays = days.filter((d) => d.minutes > 0).length;
  const monthLabel = (key: string, i: number) => {
    const m = parse(key).getMonth();
    return i === 0 || m !== parse(columns[i - 1][0]).getMonth() ? parse(key).toLocaleDateString(undefined, { month: 'short' }) : '';
  };

  return (
    <div className="ig-heat">
      <div className="ig-heat-grid" style={{ '--ig-cols': columns.length } as CSSProperties}>
        {columns.map(([key, week], i) => (
          <div key={key} className="ig-heat-col">
            <span className="ig-heat-month">{monthLabel(key, i)}</span>
            {week.map((d, r) => {
              if (!d) return <span key={r} className="ig-heat-cell is-blank" />;
              const hasHabit = habitDays?.has(d.date) ?? false;
              const hasNote = noteDays?.has(d.date) ?? false;
              const marks = [hasHabit ? 'habit logged' : null, hasNote ? 'daily note' : null].filter(Boolean).join(' · ');
              return (
                <span
                  key={d.date}
                  title={`${d.date}: ${d.minutes} min${marks ? ` (${marks})` : ''}`}
                  className={`ig-heat-cell is-${level(d.minutes)}${hasHabit ? ' has-habit' : ''}${hasNote ? ' has-note' : ''}`}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="ig-heat-foot">
        <span>
          {plural(activeDays, 'active day')} · {totalMinutes} min total
          {habitDays && habitDays.size > 0 ? ` · ${plural(habitDays.size, 'habit-log day')}` : ''}
          {noteDays && noteDays.size > 0 ? ` · ${plural(noteDays.size, 'daily note')} (today only)` : ''}
        </span>
        <span className="ig-heat-legend">
          Less
          {[0, 1, 2, 3, 4].map((l) => <span key={l} className={`ig-heat-cell is-${l}`} />)}
          More
          <span className="ig-heat-key"><span className="ig-heat-cell is-2 has-habit" /> habit logged</span>
          <span className="ig-heat-key"><span className="ig-heat-cell is-2 has-note" /> daily note</span>
        </span>
      </div>
    </div>
  );
};
