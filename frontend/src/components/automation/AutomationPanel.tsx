import type { ReactNode } from 'react';
import { Badge, Button, SectionHeader } from '../../design/ui';
import { PageState } from '../../app/PageState';
import type { UseRequestResult } from '../../data/useRequest';
import { useOnline } from '../../hooks/useOnline';
import './automationCentre.css';

type RequestLike<T> = Pick<UseRequestResult<T>, 'data' | 'error' | 'status' | 'isFetching' | 'reload'>;

export interface AutomationPanelProps<T> {
  title: string;
  description?: ReactNode;
  /** Panel test id; the offline note uses `<testId>-offline`. */
  testId: string;
  request: RequestLike<T>;
  isEmpty?: (data: T) => boolean;
  empty?: { title: string; description?: ReactNode; action?: ReactNode };
  skeleton?: ReactNode;
  what?: string;
  actions?: ReactNode;
  /** Optional toolbar (filters) rendered above the PageState so it stays usable in every data state. */
  toolbar?: ReactNode;
  className?: string;
  children: (data: T) => ReactNode;
}

/**
 * One Automation Centre panel: SectionHeader plus the four region states.
 * Loading (skeleton), empty (EmptyState with the next step), error (ErrorState with
 * Retry) come from PageState; offline (useOnline) shows an offline state when nothing
 * is loaded and an honest note over the last data when something is.
 */
export function AutomationPanel<T>({
  title,
  description,
  testId,
  request,
  isEmpty,
  empty,
  skeleton,
  what,
  actions,
  toolbar,
  className,
  children,
}: AutomationPanelProps<T>) {
  const online = useOnline();
  const classes = className ? `ac-panel ${className}` : 'ac-panel';
  const header = <SectionHeader title={title} description={description} actions={actions} />;

  if (!online && request.data === undefined) {
    return (
      <section className={classes} aria-label={title} data-testid={testId}>
        {header}
        <div className="ac-offline" role="status" data-testid={`${testId}-offline`}>
          <Badge tone="warning">Offline</Badge>
          <p>You're offline, so this panel can't load yet. It will load when you reconnect.</p>
          <Button variant="secondary" size="sm" onClick={request.reload}>
            Retry
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className={classes} aria-label={title} data-testid={testId}>
      {header}
      {!online && (
        <p className="ac-offline-note" role="status" data-testid={`${testId}-offline`}>
          <Badge tone="warning">Offline</Badge> Showing the last data loaded. Changes can't be saved until you reconnect.
        </p>
      )}
      {toolbar}
      <PageState request={request} what={what} isEmpty={isEmpty} empty={empty} skeleton={skeleton}>
        {children}
      </PageState>
    </section>
  );
}
