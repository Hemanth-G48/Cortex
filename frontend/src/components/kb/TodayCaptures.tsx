import { Link } from 'react-router-dom';
import { endpoints, type KbDailyNotes } from '../../services/api';
import { useRequest } from '../../data/useRequest';
import { Badge } from '../../design/ui';
import '../dashboard/dash.css';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * One fetch per mount through a shared key (the old `[load]` effect looped on '/', 1,253 calls in 6 s;
 * regression test `todayCaptures.requests`). No background poll: a 60 s tick here sent three requests a
 * minute and pushed `/` over the steady-state idle budget (<= 4 requests/min, Stage J plan 9.2-21); the
 * widget refetches when Overview mounts again or the key is invalidated.
 */
const loadCaptures = async (): Promise<KbDailyNotes> => {
  const [notes, , journal] = await Promise.all([
    endpoints.kb.dailyNotes.today().catch(() => null),
    endpoints.dailyLogs.list().catch(() => []),
    endpoints.journal.list().catch(() => []),
  ]);
  const base = notes ?? { date: new Date().toISOString().slice(0, 10), documents: [], schedule: [], journal: [] };
  // Merge journal entries created after the morning snapshot so the widget reflects the live day.
  // DB entries carry a date; daily-note journal items have no timestamp, so they keep their order.
  return {
    ...base,
    journal: [
      ...base.journal,
      ...journal.map((e) => ({ id: e.id, mood: e.mood ?? null, content: e.content, tags: e.tags ?? null })),
    ].slice(-20),
  };
};

export const TodayCaptures = () => {
  const { data } = useRequest(['today', 'captures'], () => loadCaptures());

  // Nothing to show until the first load lands; each source above already degrades to an empty list.
  if (!data) return null;

  const dayName = DAYS[new Date(data.date).getDay()] ?? '';

  return (
    <section className="md-card" aria-labelledby="captured-today-heading">
      <div className="md-card-head">
        <h2 id="captured-today-heading" className="md-card-title">Captured today</h2>
        <Link className="md-link" to={`/knowledge-base?doc=${data.documents[0]?.id ?? ''}`}>
          {data.date} · {dayName}
        </Link>
      </div>

      <div className="md-label">Vault notes ({data.documents.length})</div>
      {data.documents.length === 0 ? (
        <p className="md-empty">No vault documents captured today yet.</p>
      ) : (
        <ul className="md-list">
          {data.documents.map((d) => (
            <li key={d.id}>
              <Link className="md-row" to={`/knowledge-base?doc=${d.id}`}>
                <span className="md-row-main">{d.title}</span>
                {d.quality_score !== null && <Badge tone="info" icon={false}>{d.quality_score}/100</Badge>}
              </Link>
            </li>
          ))}
        </ul>
      )}

      {data.schedule.length > 0 && (
        <>
          <div className="md-label">Schedule ({data.schedule.length})</div>
          <ul className="md-list">
            {data.schedule.map((s) => (
              <li key={s.id} className={`md-row${s.done ? ' is-done' : ''}`}>
                <span className="md-time">{s.time_range}</span>
                <span className="md-row-main">{s.activity}</span>
                <Badge tone={s.done ? 'success' : 'warning'}>{s.done ? 'done' : 'planned'}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}

      {data.journal.length > 0 && (
        <>
          <div className="md-label">Journal ({data.journal.length})</div>
          <ul className="md-list">
            {data.journal.map((j) => (
              <li key={j.id} className="md-row">
                <span className="md-row-main">{j.content}</span>
                {j.mood && <Badge tone="neutral" icon={false}>{j.mood}</Badge>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};
