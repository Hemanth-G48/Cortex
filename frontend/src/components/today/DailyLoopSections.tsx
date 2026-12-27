import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { TodayOverview } from '../../services/api';
import { stateLabel } from '../mastery/stateLabels';

/**
 * Daily loop on Today and the Dashboard (P6-INT-4, P6-30 additive keys).
 *
 * Renders nothing when the backend sends none of the keys (older backend).
 * Each list is de-duplicated by its id, so a repeated id never repeats a row.
 * ``excludeDueTopicIds`` and ``excludeWeakTopicIds`` keep a topic out of a list
 * when the same page already shows it (Today's due reviews, the Dashboard's
 * weak topics).
 */

type LoopData = Pick<TodayOverview, 'priority_topics' | 'due_revisions' | 'upcoming_assessments' | 'weak_areas' | 'progress'>;

interface DailyLoopSectionsProps {
  data: LoopData;
  excludeDueTopicIds?: number[];
  excludeWeakTopicIds?: number[];
}

const uniqBy = <T,>(items: T[], key: (t: T) => string | number): T[] => {
  const seen = new Set<string | number>();
  return items.filter((t) => {
    const k = key(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const LoopList = ({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) => (
  <div style={{ marginTop: '0.55rem' }}>
    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
    {children.length === 0 ? (
      <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.2rem 0 0' }}>{empty}</p>
    ) : (
      <ul aria-label={label} style={{ listStyle: 'none', padding: 0, margin: '0.2rem 0 0' }}>{children}</ul>
    )}
  </div>
);

const Row = ({ children }: { children: ReactNode }) => (
  <li style={{ display: 'flex', gap: '0.5rem', alignItems: 'baseline', fontSize: '0.78rem', padding: '0.2rem 0' }}>{children}</li>
);

export const DailyLoopSections = ({ data, excludeDueTopicIds = [], excludeWeakTopicIds = [] }: DailyLoopSectionsProps) => {
  const headId = useId();
  const { priority_topics, due_revisions, upcoming_assessments, weak_areas, progress } = data;
  if (priority_topics === undefined && due_revisions === undefined && upcoming_assessments === undefined
    && weak_areas === undefined && progress === undefined) {
    return null;
  }

  const dueSkip = new Set(excludeDueTopicIds);
  const weakSkip = new Set(excludeWeakTopicIds);
  const priority = uniqBy(priority_topics ?? [], (t) => t.topic_id);
  const due = uniqBy((due_revisions ?? []).filter((d) => !dueSkip.has(d.topic_id)), (d) => d.topic_id);
  const upcoming = uniqBy(upcoming_assessments ?? [], (a) => a.id);
  const weak = uniqBy((weak_areas ?? []).filter((w) => !weakSkip.has(w.topic_id)), (w) => w.topic_id);

  return (
    <section className="card" aria-labelledby={headId} style={{ padding: '1rem 1.15rem' }}>
      <h3 id={headId} style={{ fontSize: '0.85rem', fontWeight: 700, margin: 0 }}>Daily loop</h3>

      {progress && (
        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
          <span style={{ fontWeight: 600 }}>Today</span>{' '}<span>{progressLine(progress.today)}</span>
          <span style={{ color: 'var(--text-muted)' }}> · this week </span><span>{progressLine(progress.week)}</span>
        </div>
      )}

      {priority_topics !== undefined && (
        <LoopList label="Priority topics" empty="No priority topics yet.">
          {priority.map((t) => (
            <Row key={t.topic_id}>
              <Link to={`/subjects/${t.subject_id}`} style={{ color: 'var(--accent)', textDecoration: 'none' }}>{t.topic_name}</Link>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>{t.reason}</span>
            </Row>
          ))}
        </LoopList>
      )}

      {due_revisions !== undefined && (
        <LoopList label="Due revisions" empty="Nothing else due for revision.">
          {due.map((d) => (
            <Row key={d.topic_id}>
              <span>{d.topic_name}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>
                {d.overdue_days > 0 ? `${plural(d.overdue_days, 'day', 'days')} overdue` : 'due today'} · {d.priority_reason}
              </span>
            </Row>
          ))}
        </LoopList>
      )}

      {upcoming_assessments !== undefined && (
        <LoopList label="Upcoming assessments" empty="No assessments in the next 14 days.">
          {upcoming.map((a) => (
            <Row key={a.id}>
              <span>{a.title}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>
                {a.days_until === 0 ? 'today' : `in ${plural(a.days_until, 'day', 'days')}`} · {a.date}
              </span>
            </Row>
          ))}
        </LoopList>
      )}

      {weak_areas !== undefined && (
        <LoopList label="Weak areas" empty="No weak areas flagged.">
          {weak.map((w) => (
            <Row key={w.topic_id}>
              <Link to={`/subjects/${w.subject_id}`} style={{ color: 'var(--accent)', textDecoration: 'none' }}>{w.topic_name}</Link>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>{stateLabel(w.state ?? w.classification) ?? w.classification}</span>
            </Row>
          ))}
        </LoopList>
      )}
    </section>
  );
};

const progressLine = (p: { observed_results: number; sessions: number; focus_minutes: number }) =>
  `${plural(p.observed_results, 'result', 'results')} · ${plural(p.sessions, 'session', 'sessions')} · ${p.focus_minutes} min`;
