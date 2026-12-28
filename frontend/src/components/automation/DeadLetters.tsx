import { Button, Table, useConfirm, type Column } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { useOnline } from '../../hooks/useOnline';
import { endpoints } from '../../services/api';
import type { EventOut } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import { eventStatus, formatDateTime, formatWord } from './automationCentre';
import './automationCentre.css';

/**
 * Dead letters (P9-G): events with `status=dead` (`GET /automation/events?status=dead`) and
 * a manual retry (`POST /automation/events/{id}/retry`). The event's dedupe key keeps a
 * replay from producing a second action.
 */
export function DeadLetters() {
  const online = useOnline();
  const confirm = useConfirm();
  const request = useRequest<EventOut[]>(['automation', 'events', 'dead'], () =>
    endpoints.automation.events.list('dead'),
  );
  const retry = useMutation<EventOut, EventOut>((event) => endpoints.automation.events.retry(event.id), {
    invalidate: [['automation']],
    success: (result, event) => `Retried ${event.event_type} event #${event.id} — ${eventStatus(result.status).label}`,
    error: "Couldn't retry the event",
  });

  const retryOne = async (event: EventOut) => {
    const ok = await confirm({
      title: `Retry ${event.event_type} event #${event.id}?`,
      message: `The scheduler dispatches the event again. Its dedupe key keeps a replayed event from producing a second action.${
        event.last_error ? ` Last error: ${event.last_error}` : ''
      }`,
      confirmLabel: 'Retry event',
    });
    if (!ok) return;
    await retry.mutate(event);
  };

  const columns: Column<EventOut>[] = [
    {
      id: 'event',
      header: 'Event',
      cell: (e) => (
        <span>
          <span>{formatWord(e.event_type)}</span>
          <span className="ac-cell-sub ac-mono">{e.dedupe_key}</span>
        </span>
      ),
    },
    { id: 'attempts', header: 'Attempts', numeric: true, cell: (e) => e.attempts },
    {
      id: 'error',
      header: 'Last error',
      cell: (e) => e.last_error ?? <span className="ac-muted">No error recorded</span>,
    },
    { id: 'created', header: 'Created', cell: (e) => formatDateTime(e.created_at) },
    {
      id: 'retry',
      header: <span className="ds-sr-only">Retry</span>,
      headerLabel: 'Retry',
      align: 'end',
      cell: (e) => (
        <Button
          variant="secondary"
          size="sm"
          disabled={!online || retry.isPending}
          aria-label={`Retry event ${e.id}`}
          onClick={() => void retryOne(e)}
        >
          Retry
        </Button>
      ),
    },
  ];

  return (
    <AutomationPanel
      title="Dead-letter events"
      description="Events that failed all automatic attempts stay here with their last error until you retry them."
      testId="automation-dead-letters"
      request={request}
      what="dead-letter events"
      isEmpty={(events) => events.length === 0}
      empty={{
        title: 'No dead-letter events',
        description: 'Events that fail every automatic attempt land here with their last error.',
        action: (
          <Button variant="secondary" onClick={request.reload}>
            Reload dead letters
          </Button>
        ),
      }}
    >
      {(events) => (
        <div className="ac-table">
          <Table<EventOut>
            caption="Dead-letter events table"
            columns={columns}
            rows={events}
            rowKey={(e) => e.id}
            density="comfortable"
          />
        </div>
      )}
    </AutomationPanel>
  );
}
