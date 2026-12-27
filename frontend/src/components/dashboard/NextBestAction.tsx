import { Link } from 'react-router-dom';
import { Skeleton } from '../../design/ui';
import type { NextAction } from './dashUtils';
import './dash.css';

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
    body = (
      <div role="status" aria-busy="true">
        <span className="ds-sr-only">Finding your next action…</span>
        <Skeleton height="1.25rem" width="40%" />
      </div>
    );
  } else if (action) {
    body = (
      <div className="md-next-row">
        <div>
          <div className="md-next-title">{action.title}</div>
          <div className="md-body">
            Why: {action.reason}{action.meta ? ` · ${action.meta}` : ''}
          </div>
        </div>
        <Link className="ds-btn ds-btn-primary ds-btn-md" to={action.cta.to}>{action.cta.label}</Link>
      </div>
    );
  } else if (incomplete) {
    body = (
      <p className="md-inline-status is-error" role="alert">
        Some data did not load, so there is no suggestion yet. Retry the failed sections below.
      </p>
    );
  } else {
    body = <p className="md-body">Nothing urgent. Pick something to study or plan tomorrow.</p>;
  }

  return (
    <section className="md-card is-accent" aria-label="Next best action">
      <div className="ds-eyebrow">Next best action</div>
      {body}
    </section>
  );
};
