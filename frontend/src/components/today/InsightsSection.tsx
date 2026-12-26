import { Link } from 'react-router-dom';
import { endpoints, type IntelContextSection, type IntelContextSources } from '../../services/api';
import { useSource } from '../../hooks/useDashboardData';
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

const chip = { fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em', padding: '0.1rem 0.45rem', borderRadius: 999 };

export const InsightsSection = () => {
  const ctx = useSource(() => Promise.resolve().then(() => endpoints.intel.context()));
  const sources = ctx.data?.sources;
  const rows = sources
    ? (Object.keys(sources) as (keyof IntelContextSources)[]).map((k) => [k, sources[k]] as const)
    : [];
  const withData = rows.filter(([, s]) => s.status === 'ok');

  return (
    <SectionFrame
      testId="today-insights"
      title="💡 Contextual insights"
      sub="What the assistant and plan can see"
      status={ctx.status}
      hasData={ctx.data !== null}
      isEmpty={withData.length === 0}
      emptyText="No context recorded yet. Add assignments, topics or notes and the insights appear here."
      onRetry={ctx.reload}
      footer={
        <p style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', margin: '0.6rem 0 0' }}>
          Review how your preferences shape these answers in{' '}
          <Link to="/settings" style={{ color: 'var(--accent)' }}>Settings → Learning preferences</Link>.
        </p>
      }
    >
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {withData.map(([key, s]) => {
          const conflicts = s.items.flatMap((it) => it.conflicts);
          return (
            <li key={key} data-testid={`insight-${key}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--border)', fontSize: '0.76rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                <strong style={{ flex: 1 }}>{SOURCE_LABEL[key] ?? key}</strong>
                <span style={{ ...chip, background: 'var(--info-muted)', color: 'var(--info)' }} title={FRESHNESS_TEXT[s.freshness]}>{s.freshness}</span>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>{s.items.length} item{s.items.length === 1 ? '' : 's'} · {STATUS_TEXT[s.status]}</span>
              </div>
              {s.items.slice(0, 2).map((it, i) => (
                <div key={`${it.source}-${i}`} style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                  {it.label} <span style={{ color: 'var(--text-muted)' }}>· {it.confidence}{it.as_of ? ` · as of ${it.as_of.slice(0, 10)}` : ''}</span>
                </div>
              ))}
              {conflicts.length > 0 && (
                <div role="note" style={{ fontSize: '0.7rem', color: 'var(--warning)', marginTop: '0.2rem' }}>
                  Conflict: {conflicts.join('; ')}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 0 && withData.length < rows.length && (
        <p style={{ fontSize: '0.7rem', color: 'var(--text-muted)', margin: '0.4rem 0 0' }}>
          {rows.length - withData.length} source{rows.length - withData.length === 1 ? ' has' : 's have'} nothing recorded yet.
        </p>
      )}
    </SectionFrame>
  );
};
