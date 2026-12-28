import type { ReactNode } from 'react';
import { EmptyState, ErrorState, Skeleton } from '../design/ui';
import type { UseRequestResult } from '../data/useRequest';

export interface PageStateProps<T> {
  request: Pick<UseRequestResult<T>, 'data' | 'error' | 'status' | 'isFetching' | 'reload'>;
  /** True when the loaded data has nothing to show. Default: an empty array. */
  isEmpty?: (data: T) => boolean;
  /** Empty state; always give the create action. */
  empty?: { title: string; description?: ReactNode; action?: ReactNode };
  /** Skeleton shaped like the content. Default: a short list of lines. */
  skeleton?: ReactNode;
  /** Name of the region for the error text ("tasks"). */
  what?: string;
  children: (data: T) => ReactNode;
}

const defaultEmpty = <T,>(d: T) => Array.isArray(d) && d.length === 0;

/**
 * loading -> skeleton, error -> ErrorState with Retry (never an empty list), ready with no rows ->
 * EmptyState with the create action. A failed refresh keeps the last good data on screen with a note.
 */
export function PageState<T>({ request, isEmpty = defaultEmpty, empty, skeleton, what, children }: PageStateProps<T>) {
  const { data, error, status, reload } = request;
  if (status === 'loading') {
    return (
      <div aria-busy="true">
        {skeleton ?? (
          <>
            {/* The label is for assistive tech only; visually the region is skeleton blocks shaped like a list. */}
            <span role="status" className="ds-sr-only">{`Loading${what ? ` ${what}` : ''}…`}</span>
            <div className="app-skeleton-stack" aria-hidden="true">
              <Skeleton height="1.5rem" width="40%" />
              <div className="app-skeleton-list">
                <Skeleton height="2rem" />
                <Skeleton height="2rem" />
                <Skeleton height="2rem" />
                <Skeleton height="2rem" width="70%" />
              </div>
            </div>
          </>
        )}
      </div>
    );
  }
  if (status === 'error' || data === undefined) {
    return <ErrorState title={`Couldn't load${what ? ` ${what}` : ''}`} message={error?.userMessage} onRetry={reload} retrying={request.isFetching} />;
  }
  if (isEmpty(data)) {
    return <EmptyState title={empty?.title ?? 'Nothing here yet'} description={empty?.description} action={empty?.action} />;
  }
  return (
    <>
      {error && (
        <p role="status" className="app-stale-note">
          Showing saved data. Couldn't refresh: {error.userMessage}{' '}
          <button type="button" className="app-link-button" onClick={reload}>Retry</button>
        </p>
      )}
      {children(data)}
    </>
  );
}
