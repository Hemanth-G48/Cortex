import type { ReactNode } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { Badge, Button, Skeleton } from '../../design/ui';
import '../dashboard/dash.css';

// Callers: pages/Today.tsx and components/today/*Section.tsx (Priorities, Risk, DayPlan,
// LearningProgress, Insights), components/dashboard/IntelSummaryCard.tsx. No existing
// section-state component covers the four states (grep: none).

export type SectionStatus = 'loading' | 'ok' | 'error';

interface SectionFrameProps {
  testId: string;
  title: string;
  sub?: string;
  status: SectionStatus;
  /** Last good data exists (shown while reloading, or offline). */
  hasData: boolean;
  isEmpty: boolean;
  /** One honest sentence on why the section is empty. No filler. */
  emptyText: string;
  error?: string | null;
  onRetry: () => void;
  /** Visible name of the retry button; set it when a page already has a plain "Retry". */
  retryLabel?: string;
  children?: ReactNode;
  /** Optional line under the body (e.g. an action error or a notice). */
  footer?: ReactNode;
}

/**
 * Shell for one intelligence section. Four states, one place:
 * loading (skeleton), empty (honest sentence), error (message and retry),
 * offline (last good data with an "offline" badge, or a not-available line).
 */
export const SectionFrame = ({
  testId, title, sub, status, hasData, isEmpty, emptyText, error, onRetry, retryLabel, children, footer,
}: SectionFrameProps) => {
  const online = useOnline();
  const offline = !online;

  let body: ReactNode;
  if (!hasData && status === 'error') {
    body = offline ? (
      <div data-testid={`${testId}-offline`} role="status" className="md-inline-status">
        You are offline, so this section cannot load yet. It will load when you reconnect.
        <RetryButton onRetry={onRetry} label={retryLabel} />
      </div>
    ) : (
      <div role="alert" className="md-inline-status is-error">
        Could not load this section{error ? `: ${error}` : '.'}
        <RetryButton onRetry={onRetry} label={retryLabel} />
      </div>
    );
  } else if (!hasData) {
    body = (
      <div data-testid={`${testId}-loading`} role="status" aria-live="polite" aria-busy="true">
        <span className="ds-sr-only">Loading {title.toLowerCase()}</span>
        <Skeleton height="0.75rem" />
        <div className="md-label" />
        <Skeleton height="0.75rem" width="70%" />
      </div>
    );
  } else {
    body = (
      <>
        {offline && (
          <div data-testid={`${testId}-offline`} role="status" className="md-inline-status">
            <Badge tone="warning">offline</Badge> Showing the last data loaded.
          </div>
        )}
        {status === 'error' && (
          <div role="alert" className="md-inline-status is-error">
            Could not refresh{error ? `: ${error}` : '.'}
            <RetryButton onRetry={onRetry} label={retryLabel} />
          </div>
        )}
        {isEmpty ? <p className="md-empty">{emptyText}</p> : children}
      </>
    );
  }

  return (
    <section data-testid={testId} aria-label={title} className="md-card">
      <div className="md-card-head">
        <div>
          <h2 className="md-card-title">{title}</h2>
          {sub && <p className="md-card-sub">{sub}</p>}
        </div>
      </div>
      {body}
      {footer}
    </section>
  );
};

const RetryButton = ({ onRetry, label = 'Retry' }: { onRetry: () => void; label?: string }) => (
  <Button size="sm" variant="ghost" onClick={onRetry}>{label}</Button>
);
