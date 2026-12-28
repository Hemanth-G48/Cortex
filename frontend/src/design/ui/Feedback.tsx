import type { CSSProperties, ReactNode } from 'react';
import { CircleAlert, Inbox, LoaderCircle, RefreshCw } from '../icons';
import { Button } from './Button';
import { cx } from './cx';

export interface EmptyStateProps {
  /** An icon element; defaults to an inbox. Decorative (aria-hidden). */
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  /** The next step: a Button or link. An empty state without a way forward is a dead end. */
  action?: ReactNode;
  /** Tighter padding for use inside cards and table rows. */
  compact?: boolean;
  className?: string;
}

/** "Nothing here yet" + what to do. For failed loads use ErrorState, never this. */
export const EmptyState = ({ icon, title, description, action, compact, className }: EmptyStateProps) => (
  <div className={cx('ds-empty', compact && 'ds-empty-compact', className)}>
    <div className="ds-empty-icon" aria-hidden="true">
      {icon ?? <Inbox size={24} />}
    </div>
    <p className="ds-empty-title">{title}</p>
    {description && <p className="ds-empty-desc">{description}</p>}
    {action && <div className="ds-empty-action">{action}</div>}
  </div>
);

export interface ErrorStateProps {
  title?: string;
  /** What went wrong, in plain words (not a stack trace). */
  message?: ReactNode;
  /** Shows a Retry button. Always pass it when the failure can be retried. */
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  className?: string;
}

/** A failed load or action. Announced to assistive tech (role=alert). */
export const ErrorState = ({ title = 'Something went wrong', message, onRetry, retrying, compact, className }: ErrorStateProps) => (
  <div role="alert" className={cx('ds-empty', 'ds-error', compact && 'ds-empty-compact', className)}>
    <div className="ds-empty-icon ds-error-icon" aria-hidden="true">
      <CircleAlert size={24} />
    </div>
    <p className="ds-empty-title">{title}</p>
    {message && <p className="ds-empty-desc">{message}</p>}
    {onRetry && (
      <div className="ds-empty-action">
        <Button variant="secondary" leadingIcon={<RefreshCw size={14} aria-hidden="true" />} loading={retrying} onClick={onRetry}>
          Retry
        </Button>
      </div>
    )}
  </div>
);

export interface LoadingStateProps {
  label?: string;
  compact?: boolean;
  className?: string;
}

/** Spinner + label for a region whose size is unknown. Prefer Skeleton when the layout is known. */
export const LoadingState = ({ label = 'Loading…', compact, className }: LoadingStateProps) => (
  <div role="status" className={cx('ds-loading', compact && 'ds-empty-compact', className)}>
    <LoaderCircle className="ds-spin" size={20} aria-hidden="true" />
    <span>{label}</span>
  </div>
);

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  /** circle for avatars. */
  shape?: 'line' | 'rect' | 'circle';
  className?: string;
  style?: CSSProperties;
}

/** Placeholder block. Decorative: wrap the region in aria-busy and give it a LoadingState/label for screen readers. */
export const Skeleton = ({ width = '100%', height, shape = 'line', className, style }: SkeletonProps) => (
  <span
    aria-hidden="true"
    className={cx('ds-skeleton', `ds-skeleton-${shape}`, className)}
    style={{ width, height: height ?? (shape === 'line' ? '0.75rem' : shape === 'circle' ? width : '4rem'), ...style }}
  />
);

export const SkeletonText = ({ lines = 3 }: { lines?: number }) => (
  <div className="ds-skeleton-text" aria-hidden="true">
    {Array.from({ length: lines }, (_, i) => (
      <Skeleton key={i} width={i === lines - 1 ? '60%' : '100%'} />
    ))}
  </div>
);
