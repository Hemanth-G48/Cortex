import { Badge, Button, Drawer, EmptyState, SectionHeader, Table, type Column } from '../../design/ui';
import { PageState } from '../../app/PageState';
import type { UseRequestResult } from '../../data/useRequest';
import type { KbJob } from '../../services/api';
import { useJobDetail } from './automationData';
import { formatDateTime, itemsText, jobStatus, summaryText } from './format';
import './automation.css';

const SHOWN = 15;

/** Auto-run jobs only: scans and imports have their own list in Second Brain. */
export const autoRuns = (jobs: KbJob[]): KbJob[] => jobs.filter((j) => j.job_type === 'auto');

interface HistoryProps {
  request: UseRequestResult<KbJob[]>;
  onOpen: (id: number) => void;
}

/** Recent runs, newest first, from the server's job log. Read-only: there is no retry or cancel endpoint. */
export function RunHistory({ request, onOpen }: HistoryProps) {
  const columns: Column<KbJob>[] = [
    { id: 'job', header: 'Job', cell: (j) => <span className="au-mono">{j.ref_type ?? 'unknown'}</span> },
    { id: 'status', header: 'Status', cell: (j) => { const s = jobStatus(j.status); return <Badge tone={s.tone}>{s.label}</Badge>; } },
    { id: 'started', header: 'Started', cell: (j) => <span className="au-num">{formatDateTime(j.created_at)}</span> },
    { id: 'finished', header: 'Finished', cell: (j) => <span className="au-num">{formatDateTime(j.finished_at)}</span> },
    { id: 'items', header: 'Items', cell: (j) => <span className="au-num">{itemsText(j.processed_items, j.total_items)}</span> },
    {
      id: 'details',
      header: <span className="ds-sr-only">Details</span>,
      headerLabel: 'Details',
      align: 'end',
      cell: (j) => <Button variant="ghost" size="sm" aria-label={`Details of ${j.ref_type ?? 'job'} run ${j.id}`} onClick={() => onOpen(j.id)}>Details</Button>,
    },
  ];
  return (
    <section className="au-section" aria-label="Recent runs">
      <SectionHeader level={2} title="Recent runs" description="Newest first, from the server’s job log. A run cannot be retried or cancelled yet." />
      <PageState
        request={request}
        what="recent runs"
        isEmpty={(jobs) => autoRuns(jobs).length === 0}
        empty={{ title: 'No auto-run jobs have run yet', description: 'Press Run now on a job above. Its result will be listed here.' }}
      >
        {(jobs) => (
          <div className="au-table">
            <Table caption="Recent auto-run jobs" columns={columns} rows={autoRuns(jobs).slice(0, SHOWN)} rowKey={(j) => j.id} density="comfortable" empty={<EmptyState compact title="No runs" />} />
          </div>
        )}
      </PageState>
    </section>
  );
}

/** One run in full, read from `kb.jobs.get`; fetched only while the drawer is open. */
export function RunDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const detail = useJobDetail(id);
  return (
    <Drawer open={id !== null} title={id !== null ? `Run #${id}` : 'Run'} description="Result of one auto-run job." onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <PageState request={detail} what="this run" isEmpty={() => false}>
        {(j) => {
          const s = jobStatus(j.status);
          const summary = summaryText(j.summary);
          return (
            <div className="au-detail">
              <dl className="au-facts">
                <dt>Job</dt><dd className="au-mono">{j.ref_type ?? 'unknown'}</dd>
                <dt>Status</dt><dd><Badge tone={s.tone}>{s.label}</Badge></dd>
                <dt>Started</dt><dd className="au-num">{formatDateTime(j.created_at)}</dd>
                <dt>Finished</dt><dd className="au-num">{formatDateTime(j.finished_at)}</dd>
                <dt>Items</dt><dd className="au-num">{itemsText(j.processed_items, j.total_items)}</dd>
                <dt>Result</dt><dd>{summary ?? 'The job reported no counts.'}</dd>
              </dl>
              {j.error && (
                <div>
                  <h3 className="ds-title-card">Error</h3>
                  <p className="au-error">{j.error}</p>
                </div>
              )}
            </div>
          );
        }}
      </PageState>
    </Drawer>
  );
}
