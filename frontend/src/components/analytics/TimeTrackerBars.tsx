import type { CSSProperties } from 'react';
import type { WeeklyFocus } from '../../services/api';
import { fmtMinutes, plural, shortDate } from '../../utils/insights';
import '../shared/insights.css';

interface TimeTrackerBarsProps {
  data: WeeklyFocus[];
}

/**
 * Weekly focus minutes as vertical bars. Pure presentation; each bar's height is a data-driven custom
 * property. The value is written above the bar when there is room, and always in the tooltip.
 */
export const TimeTrackerBars = ({ data }: TimeTrackerBarsProps) => {
  if (data.length === 0) return <p className="ig-muted ig-small">No focus data yet.</p>;
  const max = Math.max(...data.map((d) => d.minutes), 1);
  const total = data.reduce((s, d) => s + d.minutes, 0);
  const step = Math.ceil(data.length / 10);
  const showValues = data.length <= 14;
  return (
    <div className="ig-bars">
      <div className="ig-bars-plot">
        {data.map((d, i) => (
          <div key={d.week ?? i} className="ig-bar-col" title={`Week of ${d.label}: ${d.minutes} min`}>
            <span className="ig-bar-value ig-num">{showValues && d.minutes > 0 ? fmtMinutes(d.minutes) : ''}</span>
            <span className={`ig-bar${d.minutes > 0 ? '' : ' is-zero'}`} style={{ '--ig-h': `${(d.minutes / max) * 100}%` } as CSSProperties} />
            <span className="ig-bar-label">{i % step === 0 ? shortDate(d.label) : ''}</span>
          </div>
        ))}
      </div>
      <p className="ig-muted ig-small">
        {total} minutes of focused work across {plural(data.filter((d) => d.minutes > 0).length, 'active week')}
      </p>
    </div>
  );
};
