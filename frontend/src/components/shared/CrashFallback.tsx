import './errorStates.css';

interface CrashFallbackProps {
  title: string;
  error: Error;
  onRetry: () => void;
}

/**
 * Shared recovery UI for error boundaries: title + error message + Retry /
 * Reload actions. Used by the route-level boundary in App.tsx and any
 * page-specific boundary (e.g. the Learning Path Planner) that wants the
 * same look.
 */
export function CrashFallback({ title, error, onRetry }: CrashFallbackProps) {
  return (
    <div className="notice notice-error crash-notice" role="alert">
      <strong>{title}</strong>
      <span className="crash-message">
        {error.message || 'An unexpected error occurred.'}
      </span>
      <span className="crash-actions">
        <button type="button" className="btn" onClick={onRetry}>
          ↻ Retry
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </span>
    </div>
  );
}
