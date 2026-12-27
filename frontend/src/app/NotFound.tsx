import { Link, useLocation } from 'react-router-dom';
import { EmptyState } from '../design/ui';

/** Real 404 for any path no route or redirect matches. */
export function NotFound() {
  const { pathname } = useLocation();
  return (
    <div className="app-not-found" data-testid="not-found">
      <h1 className="ds-title-page" tabIndex={-1}>Page not found</h1>
      <EmptyState
        title="There is nothing at this address"
        description={<>No page matches <code>{pathname}</code>. It may have been moved or mistyped.</>}
        action={<Link className="ds-btn ds-btn-primary" to="/">Go to Overview</Link>}
      />
    </div>
  );
}
