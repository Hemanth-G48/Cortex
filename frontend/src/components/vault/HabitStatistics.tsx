import './habit-cards.css';

interface HabitStat {
  habit: string;
  records_this_month: number;
  /** null = not reported; shown as not available, never as 0. */
  days_missed: number | null;
  /** null = not reported; no badge is shown (a missing value is not a "no record" claim). */
  is_new_record: boolean | null;
}

interface HabitStatisticsProps {
  stats: HabitStat[];
}

// Imported eagerly by the sidebar: plain markup and one small stylesheet, no design/ui barrel (keeps the main bundle small).
/** Sidebar widget: one stat card per habit (records, missed days, new-record badge). */
export const HabitStatistics = ({ stats }: HabitStatisticsProps) => (
  <div className="hm-card">
    <h3 className="hm-heading">Habit Statistics</h3>
    <div className="hm-stat-list">
      {stats.map((s) => (
        <div key={s.habit} className="hm-stat">
          <div className="hm-stat-head">
            <span className="hm-title">{s.habit}</span>
            {s.is_new_record === true && <span className="hm-badge" data-tone="green">New record</span>}
          </div>
          <p className="hm-muted">
            Records this month: <strong>{s.records_this_month}</strong> · Days missed: <strong>{s.days_missed ?? 'not available'}</strong>
          </p>
        </div>
      ))}
      {stats.length === 0 && <p className="hm-muted">No habits yet</p>}
    </div>
  </div>
);
