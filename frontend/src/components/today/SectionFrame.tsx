import type { ReactNode } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { SkeletonBox } from '../shared/Skeleton';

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
      <div data-testid={`${testId}-offline`} role="status" style={line}>
        You are offline, so this section cannot load yet. It will load when you reconnect.
        <RetryButton onRetry={onRetry} label={retryLabel} />
      </div>
    ) : (
      <div role="alert" style={{ ...line, color: 'var(--danger)' }}>
        Could not load this section{error ? `: ${error}` : '.'}
        <RetryButton onRetry={onRetry} label={retryLabel} />
      </div>
    );
  } else if (!hasData) {
    body = (
      <div data-testid={`${testId}-loading`} role="status" aria-live="polite" style={{ padding: '0.4rem 0' }}>
        <span style={visuallyHidden}>Loading {title.toLowerCase()}</span>
        <SkeletonBox height={12} style={{ marginBottom: 6 }} />
        <SkeletonBox height={12} width="70%" />
      </div>
    );
  } else {
    body = (
      <>
        {offline && (
          <div data-testid={`${testId}-offline`} role="status" style={{ ...line, fontSize: '0.7rem' }}>
            <span style={offlineBadge}>offline</span> Showing the last data loaded.
          </div>
        )}
        {status === 'error' && (
          <div role="alert" style={{ ...line, color: 'var(--danger)' }}>
            Could not refresh{error ? `: ${error}` : '.'}
            <RetryButton onRetry={onRetry} label={retryLabel} />
          </div>
        )}
        {isEmpty ? <p style={emptyStyle}>{emptyText}</p> : children}
      </>
    );
  }

  return (
    <section data-testid={testId} aria-label={title} className="card" style={{ padding: '1rem 1.15rem' }}>
      <h3 style={{ fontSize: '0.85rem', fontWeight: 700, margin: 0 }}>{title}</h3>
      {sub && <p style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0.2rem 0 0.5rem' }}>{sub}</p>}
      {body}
      {footer}
    </section>
  );
};

const RetryButton = ({ onRetry, label = 'Retry' }: { onRetry: () => void; label?: string }) => (
  <button type="button" className="btn btn-sm btn-ghost" style={{ marginLeft: '0.5rem' }} onClick={onRetry}>
    {label}
  </button>
);

const line = { fontSize: '0.78rem', color: 'var(--text-secondary)', padding: '0.3rem 0', display: 'flex', alignItems: 'center', flexWrap: 'wrap' as const, gap: '0.3rem' };
const emptyStyle = { fontSize: '0.75rem', color: 'var(--text-muted)', padding: '0.4rem 0', margin: 0 };
const offlineBadge = { fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, padding: '0.1rem 0.45rem', borderRadius: 999, background: 'var(--warning-muted)', color: 'var(--warning)' };
const visuallyHidden = { position: 'absolute' as const, width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' as const };
