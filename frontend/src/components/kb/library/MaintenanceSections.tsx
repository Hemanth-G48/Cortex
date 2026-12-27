import { Link } from 'react-router-dom';
import { Badge, Button, SectionHeader } from '../../../design/ui';
import { PageState } from '../../../app/PageState';
import type { UseRequestResult } from '../../../data/useRequest';
import type { KbAutomationJob, KbDuplicatesResponse, KbJob } from '../../../services/api';
import { JOB_TONE, formatDateTime } from './format';
import '../secondBrain.css';

const DUPLICATES_SHOWN = 10;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface DuplicatesSectionProps {
  request: UseRequestResult<KbDuplicatesResponse>;
  scanning: boolean;
  onScan: () => void;
  onMerge: (keepId: number, mergeId: number) => void;
  onArchive: (docId: number) => void;
}

export function DuplicatesSection({ request, scanning, onScan, onMerge, onArchive }: DuplicatesSectionProps) {
  const total = request.data?.total ?? request.data?.items.length ?? 0;
  return (
    <section className="sb-section" aria-label="Near-duplicates">
      <SectionHeader
        level={2}
        title={`Near-duplicates (${total})`}
        description="Documents that look like copies of each other. Merging keeps one and moves the rest of its content over."
        actions={<Button size="sm" loading={scanning} onClick={onScan}>{scanning ? 'Scanning…' : 'Scan for duplicates'}</Button>}
      />
      <PageState
        request={request}
        what="duplicates"
        isEmpty={(d) => d.items.length === 0}
        empty={{ title: 'No duplicate pairs', description: 'Run a scan to detect near-duplicate documents.' }}
      >
        {({ items }) => (
          <div className="sb-stack-tight">
            <ul className="sb-list sb-panel sb-panel-flush">
              {items.slice(0, DUPLICATES_SHOWN).map((d) => (
                <li key={`${d.document_id}-${d.duplicate_of_id}`} className="sb-item">
                  <span>#<strong>{d.document_id}</strong> ≅ #<strong>{d.duplicate_of_id}</strong></span>
                  <Badge tone={d.similarity >= 0.95 ? 'danger' : 'warning'}>{(d.similarity * 100).toFixed(0)}% similar</Badge>
                  <span className="sb-meta">{d.method}</span>
                  <span className="sb-item-actions sb-right">
                    <Button size="sm" aria-label={`Merge document ${d.document_id} into ${d.duplicate_of_id}`} onClick={() => onMerge(d.duplicate_of_id, d.document_id)}>Merge</Button>
                    <Button size="sm" variant="ghost" aria-label={`Archive document ${d.document_id}`} onClick={() => onArchive(d.document_id)}>Archive</Button>
                  </span>
                </li>
              ))}
            </ul>
            {total > DUPLICATES_SHOWN && (
              <p className="sb-hint">Showing the first {Math.min(DUPLICATES_SHOWN, items.length)} of {total} pairs.</p>
            )}
          </div>
        )}
      </PageState>
    </section>
  );
}

interface AutomationSectionProps {
  request: UseRequestResult<KbAutomationJob[]>;
  running: string | null;
  onRun: (name: string) => void;
}

export function AutomationSection({ request, running, onRun }: AutomationSectionProps) {
  const count = request.data?.length ?? 0;
  return (
    <section className="sb-section" aria-label="Automation jobs">
      <SectionHeader
        level={2}
        title={`Automation jobs (${count})`}
        description={<>Batch jobs that produce review queues. Nothing is applied until you approve it. Toggles default to off. See also <Link className="sb-link" to="/workflows">Automation</Link>.</>}
      />
      <PageState request={request} what="automation jobs" empty={{ title: 'No automation jobs registered' }}>
        {(jobs) => (
          <div className="sb-auto-grid">
            {jobs.map((j) => (
              <div key={j.name} className="sb-panel sb-auto-card">
                <div className="sb-row">
                  <strong>{j.name}</strong>
                  <span className="sb-right"><Badge tone={j.enabled ? 'success' : 'neutral'} icon={j.enabled}>{j.enabled ? 'On' : 'Off'}</Badge></span>
                </div>
                <p className="sb-secondary">{j.description}</p>
                <p className="sb-meta">
                  {j.budget_kind ? `Budget: ${j.budget_kind}` : 'No LLM cost'}
                  {j.cap != null ? ` · cap ${j.cap}` : ''}
                </p>
                <div>
                  <Button size="sm" disabled={running != null} loading={running === j.name} onClick={() => onRun(j.name)}>
                    {running === j.name ? 'Running…' : `Run ${j.name}`}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </PageState>
    </section>
  );
}

const progress = (j: KbJob) => (j.total_items > 0 ? Math.round((j.processed_items / j.total_items) * 100) : 0);

export function JobsSection({ request }: { request: UseRequestResult<KbJob[]> }) {
  return (
    <section className="sb-section" aria-label="Recent jobs">
      <SectionHeader level={2} title="Recent jobs" description="Scans, reindexes and imports running in the background." />
      <PageState request={request} what="jobs" empty={{ title: 'No jobs yet', description: 'Scan a source to get started.' }}>
        {(jobs) => (
          <ul className="sb-list sb-panel sb-panel-flush">
            {jobs.slice(0, 8).map((j) => (
              <li key={j.id} className="sb-item">
                <Badge tone={JOB_TONE[j.status] ?? 'neutral'}>{cap(j.status)}</Badge>
                <strong>{j.job_type}</strong>
                <progress className="sb-progress sb-job-bar" aria-label={`${j.job_type} progress`} max={100} value={progress(j)} />
                <span className="sb-meta sb-num">{j.processed_items}/{j.total_items} · {formatDateTime(j.finished_at ?? j.created_at)}</span>
                {j.summary && <span className="sb-meta sb-num">+{j.summary.added ?? 0} · ~{j.summary.changed ?? 0} · dup {j.summary.duplicates_found ?? 0}</span>}
                {j.error && <span className="sb-error-text" title={j.error}>{j.error.length > 80 ? `${j.error.slice(0, 80)}…` : j.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </section>
  );
}
