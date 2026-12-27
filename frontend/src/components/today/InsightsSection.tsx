import { Link } from 'react-router-dom';
import { endpoints, type IntelContextSection, type IntelContextSources } from '../../services/api';
import { useKeyedSource } from '../../hooks/useDashboardData';
import { Badge } from '../../design/ui';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). Reads GET /api/kb/context once (ContextBundle.sources).
// Shows the backend's status, freshness and conflict labels only; nothing is computed here.

const SOURCE_LABEL: Record<string, string> = {
  assignments: 'Assignments',
  courses: 'Courses',
  academic: 'Academic',
  tasks: 'Tasks',
  mastery: 'Mastery',
  activity: 'Activity',
  notes: 'Notes',
  preferences: 'Preferences',
  history: 'History',
  memory: 'Memory',
  plan: 'Plan',
};

const STATUS_TEXT: Record<IntelContextSection['status'], string> = {
  ok: 'has data',
  empty: 'nothing recorded yet',
  unavailable: 'not available',
};

const FRESHNESS_TEXT: Record<IntelContextSection['freshness'], string> = {
  fresh: 'fresh',
  stale: 'stale (older than the stale window)',
  unknown: 'unknown (no timestamp)',
};

export const InsightsSection = () => {
  const ctx = useKeyedSource(['intel', 'context'], () => Promise.resolve().then(() => endpoints.intel.context()));
  const sources = ctx.data?.sources;
  const rows = sources
    ? (Object.keys(sources) as (keyof IntelContextSources)[]).map((k) => [k, sources[k]] as const)
    : [];
  const withData = rows.filter(([, s]) => s.status === 'ok');

  return (
    <SectionFrame
      testId="today-insights"
      title="Contextual insights"
      sub="What the assistant and plan can see"
      status={ctx.status}
      hasData={ctx.data !== null}
      isEmpty={withData.length === 0}
      emptyText="No context recorded yet. Add assignments, topics or notes and the insights appear here."
      onRetry={ctx.reload}
      footer={
        <p className="md-note">
          Review how your preferences shape these answers in{' '}
          <Link className="md-link" to="/settings">Settings → Learning preferences</Link>.
        </p>
      }
    >
      <ul className="md-list">
        {withData.map(([key, s]) => {
          const conflicts = s.items.flatMap((it) => it.conflicts);
          return (
            <li key={key} data-testid={`insight-${key}`} className="md-item">
              <div className="md-item-head">
                <strong className="md-item-title">{SOURCE_LABEL[key] ?? key}</strong>
                <span title={FRESHNESS_TEXT[s.freshness]}><Badge tone={s.freshness === 'fresh' ? 'success' : 'neutral'} icon={false}>{s.freshness}</Badge></span>
                <span className="md-meta">{s.items.length} item{s.items.length === 1 ? '' : 's'} · {STATUS_TEXT[s.status]}</span>
              </div>
              {s.items.slice(0, 2).map((it, i) => (
                <div key={`${it.source}-${i}`} className="md-body">
                  {it.label} <span className="md-meta">· {it.confidence}{it.as_of ? ` · as of ${it.as_of.slice(0, 10)}` : ''}</span>
                </div>
              ))}
              {conflicts.length > 0 && (
                <div role="note" className="md-note is-warning">
                  Conflict: {conflicts.join('; ')}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 0 && withData.length < rows.length && (
        <p className="md-meta">
          {rows.length - withData.length} source{rows.length - withData.length === 1 ? ' has' : 's have'} nothing recorded yet.
        </p>
      )}
    </SectionFrame>
  );
};
