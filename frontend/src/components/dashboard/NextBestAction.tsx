import { Link } from 'react-router-dom';
import type { NextAction } from './dashUtils';

interface NextBestActionProps {
  action: NextAction | null;
  loading: boolean;
  /** At least one source behind the choice failed to load. */
  incomplete: boolean;
}

/** The one thing to do next, with the reason it was picked (DASH-2, section 7.2). */
export const NextBestAction = ({ action, loading, incomplete }: NextBestActionProps) => {
  let body;
  if (loading) {
    body = <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }} role="status">Finding your next action…</p>;
  } else if (action) {
    body = (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: '1rem', fontWeight: 700 }}>{action.title}</div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
            Why: {action.reason}{action.meta ? ` · ${action.meta}` : ''}
          </div>
        </div>
        <Link className="btn btn-primary btn-sm" to={action.cta.to}>▶ {action.cta.label}</Link>
      </div>
    );
  } else if (incomplete) {
    body = (
      <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--danger)' }} role="alert">
        Some data did not load, so there is no suggestion yet. Retry the failed sections below.
      </p>
    );
  } else {
    body = <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Nothing urgent. Pick something to study or plan tomorrow.</p>;
  }

  return (
    <section
      className="card"
      aria-label="Next best action"
      style={{ padding: '0.9rem 1.25rem', marginBottom: '1rem', borderLeft: '3px solid var(--accent)' }}
    >
      <div style={{ fontSize: '0.7rem', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', marginBottom: '0.35rem' }}>
        🎯 Next best action
      </div>
      {body}
    </section>
  );
};
