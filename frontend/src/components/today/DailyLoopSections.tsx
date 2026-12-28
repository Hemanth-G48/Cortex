import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { TodayOverview } from '../../services/api';
import { stateLabel } from '../shared/mastery/stateLabels';
import '../dashboard/dash.css';

/**
 * Daily loop on My Day and the Overview (P6-INT-4, P6-30 additive keys).
 *
 * Renders nothing when the backend sends none of the keys (older backend).
 * Each list is de-duplicated by its id, so a repeated id never repeats a row.
 * ``excludeDueTopicIds`` and ``excludeWeakTopicIds`` keep a topic out of a list
 * when the same page already shows it (My Day's due reviews, the Overview's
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
  <div>
    <div className="md-label">{label}</div>
    {children.length === 0 ? (
      <p className="md-empty">{empty}</p>
    ) : (
      <ul aria-label={label} className="md-list">{children}</ul>
    )}
  </div>
);

const Row = ({ children }: { children: ReactNode }) => (
  <li className="md-row">{children}</li>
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
    <section className="md-card" aria-labelledby={headId}>
      <div className="md-card-head">
        <h2 id={headId} className="md-card-title">Daily loop</h2>
      </div>

      {progress && (
        <p className="md-body">
          <span className="md-strong">Today</span>{' '}<span>{progressLine(progress.today)}</span>
          <span className="md-meta"> · this week </span><span>{progressLine(progress.week)}</span>
        </p>
      )}

      {priority_topics !== undefined && (
        <LoopList label="Priority topics" empty="No priority topics yet.">
          {priority.map((t) => (
            <Row key={t.topic_id}>
              <Link className="md-row-main" to={`/subjects/${t.subject_id}`}>{t.topic_name}</Link>
              <span className="md-meta">{t.reason}</span>
            </Row>
          ))}
        </LoopList>
      )}

      {due_revisions !== undefined && (
        <LoopList label="Due revisions" empty="Nothing else due for revision.">
          {due.map((d) => (
            <Row key={d.topic_id}>
              <span className="md-row-main">{d.topic_name}</span>
              <span className="md-meta">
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
              <span className="md-row-main">{a.title}</span>
              <span className="md-meta">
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
              <Link className="md-row-main" to={`/subjects/${w.subject_id}`}>{w.topic_name}</Link>
              <span className="md-meta">{stateLabel(w.state ?? w.classification) ?? w.classification}</span>
            </Row>
          ))}
        </LoopList>
      )}
    </section>
  );
};

const progressLine = (p: { observed_results: number; sessions: number; focus_minutes: number }) =>
  `${plural(p.observed_results, 'result', 'results')} · ${plural(p.sessions, 'session', 'sessions')} · ${p.focus_minutes} min`;
