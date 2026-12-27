import { endpoints } from '../../services/api';
import { useRequest } from '../../data/useRequest';
import { Check, Clock } from '../../design/icons';
import { ErrorState, Skeleton } from '../../design/ui';
import { formatTime, relativeDate } from '../../utils/formatters';
import '../dashboard/dash.css';

/** List of reminders with relative dates. Loading, empty and error are three different states. */
export const RemindersList = () => {
  const { data, status, reload, isFetching } = useRequest(['reminders'], () => endpoints.reminders.list());

  if (status === 'loading') return <div role="status" aria-busy="true"><span className="ds-sr-only">Loading reminders…</span><Skeleton height="0.75rem" /></div>;
  if (status === 'error' || !data) {
    return <ErrorState compact title="Couldn't load reminders" onRetry={reload} retrying={isFetching} />;
  }
  if (!data.length) return <p className="md-empty reminders-empty">No reminders yet.</p>;

  return (
    <ul className="md-list">
      {data.map((r) => (
        <li key={r.id} className={`md-row${r.is_completed ? ' is-done' : ''}`}>
          <span className="md-reminder-icon">{r.is_completed ? <Check size={16} aria-label="Done" /> : <Clock size={16} aria-label="Pending" />}</span>
          <div className="md-reminder-body">
            <div className="md-reminder-title">{r.title}</div>
            <div className="md-meta">
              {r.date && <span>{relativeDate(r.date)}</span>}
              {r.date && r.time && <span> · </span>}
              {r.time && <span>at {formatTime(r.time)}</span>}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
};
