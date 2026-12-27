import type { KbAutomationJob, KbDuplicateItem, KbJob } from '../../../services/api';
import { JOB_COLORS, formatDateTime, mutedText } from './format';
import { Chip } from './primitives';

const heading = { fontSize: '0.95rem', margin: 0 } as const;
const headingRow = { display: 'flex', alignItems: 'center', gap: '0.75rem', margin: '1.25rem 0 0.5rem' } as const;

interface DuplicatesSectionProps {
  duplicates: KbDuplicateItem[];
  total: number;
  scanning: boolean;
  onScan: () => void;
  onMerge: (keepId: number, mergeId: number) => void;
  onArchive: (docId: number) => void;
}

const DUPLICATES_SHOWN = 10;

export function DuplicatesSection({ duplicates, total, scanning, onScan, onMerge, onArchive }: DuplicatesSectionProps) {
  return (
    <section aria-labelledby="kb-duplicates-heading">
      <div style={headingRow}>
        <h3 id="kb-duplicates-heading" style={heading}>
          ♻️ Near-duplicates ({total})
        </h3>
        <button type="button" className="btn btn-sm btn-ghost" disabled={scanning} onClick={onScan}>
          {scanning ? 'Scanning…' : '▶ Scan for duplicates'}
        </button>
      </div>
      {duplicates.length === 0 ? (
        <p style={mutedText}>No duplicate pairs — run a scan to detect near-duplicate documents.</p>
      ) : (
        <>
          <ul style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', listStyle: 'none', margin: 0, padding: 0 }}>
            {duplicates.slice(0, DUPLICATES_SHOWN).map((d) => (
              <li
                key={`${d.document_id}-${d.duplicate_of_id}`}
                className="card"
                style={{ padding: '0.6rem 1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}
              >
                <span style={{ fontSize: '0.8rem' }}>
                  #<strong>{d.document_id}</strong> ≅ #<strong>{d.duplicate_of_id}</strong>
                </span>
                <Chip label={`${(d.similarity * 100).toFixed(0)}%`} color={d.similarity >= 0.95 ? '#f87171' : '#f59e0b'} />
                <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{d.method}</span>
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Merge document ${d.document_id} into ${d.duplicate_of_id}`}
                  onClick={() => onMerge(d.duplicate_of_id, d.document_id)}
                >
                  Merge
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Archive document ${d.document_id}`}
                  onClick={() => onArchive(d.document_id)}
                >
                  Archive
                </button>
              </li>
            ))}
          </ul>
          {total > DUPLICATES_SHOWN && (
            <p style={{ ...mutedText, fontSize: '0.72rem', marginTop: '0.4rem' }}>
              Showing the first {Math.min(DUPLICATES_SHOWN, duplicates.length)} of {total} pairs.
            </p>
          )}
        </>
      )}
    </section>
  );
}

interface AutomationSectionProps {
  jobs: KbAutomationJob[];
  running: string | null;
  onRun: (name: string) => void;
}

export function AutomationSection({ jobs, running, onRun }: AutomationSectionProps) {
  return (
    <section aria-labelledby="kb-automation-heading">
      <div style={{ ...headingRow, gap: '0.6rem' }}>
        <h3 id="kb-automation-heading" style={heading}>
          🤖 Automation ({jobs.length} jobs)
        </h3>
        <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
          Batch jobs → review queues → apply. Toggles default off.
        </span>
      </div>
      {jobs.length === 0 ? (
        <p style={mutedText}>No automation jobs registered.</p>
      ) : (
        <div className="card-grid">
          {jobs.map((j) => (
            <div
              key={j.name}
              className="card"
              style={{ padding: '0.7rem 0.9rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                <strong style={{ fontSize: '0.8rem' }}>{j.name}</strong>
                <Chip label={j.enabled ? 'on' : 'off'} color={j.enabled ? '#10b981' : '#9ca3af'} />
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>{j.description}</div>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
                {j.budget_kind ? `budget: ${j.budget_kind}` : 'no LLM cost'}
                {j.cap != null ? ` · cap: ${j.cap}` : ''}
              </div>
              <div style={{ marginTop: '0.15rem' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={running != null}
                  onClick={() => onRun(j.name)}
                >
                  {running === j.name ? 'Running…' : `▶ Run ${j.name}`}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const progress = (j: KbJob) => (j.total_items > 0 ? Math.round((j.processed_items / j.total_items) * 100) : 0);

export function JobsSection({ jobs }: { jobs: KbJob[] }) {
  return (
    <section aria-labelledby="kb-jobs-heading">
      <h3 id="kb-jobs-heading" style={{ margin: '1.25rem 0 0.5rem', fontSize: '0.95rem' }}>
        ⚙️ Jobs
      </h3>
      {jobs.length === 0 ? (
        <p style={mutedText}>No jobs yet — scan a source to get started.</p>
      ) : (
        <ul style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', listStyle: 'none', margin: 0, padding: 0 }}>
          {jobs.slice(0, 8).map((j) => (
            <li
              key={j.id}
              className="card"
              style={{ padding: '0.6rem 1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}
            >
              <Chip label={j.status} color={JOB_COLORS[j.status] ?? 'var(--text-secondary)'} />
              <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{j.job_type}</span>
              <div style={{ flex: 1, minWidth: 120 }}>
                <div
                  role="progressbar"
                  aria-label={`${j.job_type} progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress(j)}
                  style={{ height: 6, borderRadius: 3, background: 'var(--muted, #e5e7eb)', overflow: 'hidden' }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${progress(j)}%`,
                      background: JOB_COLORS[j.status] ?? 'var(--info)',
                      transition: 'width 0.4s',
                    }}
                  />
                </div>
              </div>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                {j.processed_items}/{j.total_items} · {formatDateTime(j.finished_at ?? j.created_at)}
              </span>
              {j.summary && (
                <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                  +{j.summary.added ?? 0} · ~{j.summary.changed ?? 0} · dup {j.summary.duplicates_found ?? 0}
                </span>
              )}
              {j.error && (
                <span style={{ fontSize: '0.72rem', color: '#f87171' }} title={j.error}>
                  ⚠ {j.error.length > 80 ? `${j.error.slice(0, 80)}…` : j.error}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
