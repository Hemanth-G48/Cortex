import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Field, Input, Pagination, Table, type Column } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { AuditOut } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import {
  auditDecision,
  auditOutcome,
  formatDateTime,
  formatWord,
  shortHash,
} from './automationCentre';
import './automationCentre.css';

const PAGE_SIZE = 20;
const FETCH_LIMIT = 200;

function parseRunId(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: null };
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n <= 0) {
    return { value: null, error: 'Enter a whole run number greater than 0 (for example 3).' };
  }
  return { value: n, error: null };
}

/**
 * Audit tab (P9-G): `action_audit` rows from `GET /automation/audit?run_id=&limit=`,
 * paginated in the client, filterable by run. Rows show ids, hashes and bounded metadata only.
 */
export function AuditHistory() {
  const [runInput, setRunInput] = useState('');
  const [runFilter, setRunFilter] = useState<number | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const request = useRequest<AuditOut[]>(['automation', 'audit', runFilter ?? 'all'], () =>
    endpoints.automation.audit.list(runFilter, FETCH_LIMIT),
  );

  useEffect(() => {
    setPage(1);
  }, [runFilter, request.data]);

  const applyFilter = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseRunId(runInput);
    if (parsed.error) {
      setFilterError(parsed.error);
      return;
    }
    setFilterError(null);
    setRunFilter(parsed.value);
  };

  const clearFilter = () => {
    setRunInput('');
    setRunFilter(null);
    setFilterError(null);
  };

  const rows = request.data ?? [];
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const from = rows.length === 0 ? 0 : (current - 1) * PAGE_SIZE + 1;
  const to = Math.min(current * PAGE_SIZE, rows.length);
  const shown = rows.slice((current - 1) * PAGE_SIZE, to);

  const columns: Column<AuditOut>[] = [
    { id: 'seq', header: 'Seq', numeric: true, width: '3.5rem', cell: (a) => a.seq },
    { id: 'when', header: 'When', cell: (a) => formatDateTime(a.created_at) },
    { id: 'actor', header: 'Actor', cell: (a) => formatWord(a.actor) },
    {
      id: 'tool',
      header: 'Tool',
      cell: (a) => (
        <span>
          <span className="ac-mono">{a.tool}</span>
          <span className="ac-cell-sub">{a.level == null ? 'Level not recorded' : `Level L${a.level}`}</span>
        </span>
      ),
    },
    {
      id: 'decision',
      header: 'Decision',
      cell: (a) => {
        const decision = auditDecision(a.decision);
        const outcome = auditOutcome(a.outcome);
        return (
          <span>
            <Badge tone={decision.tone}>{decision.label}</Badge>
            <span className="ac-cell-sub">{outcome ? `Outcome: ${outcome.label}` : 'No outcome recorded'}</span>
          </span>
        );
      },
    },
    {
      id: 'run',
      header: 'Run / step',
      cell: (a) =>
        a.run_id == null ? (
          <span className="ac-muted">—</span>
        ) : (
          <span>
            #{a.run_id}
            {a.step_id != null && <span className="ac-cell-sub">step #{a.step_id}</span>}
          </span>
        ),
    },
    {
      id: 'inputs_hash',
      header: 'Inputs hash',
      cell: (a) =>
        a.inputs_hash ? (
          <span className="ac-mono" title={a.inputs_hash}>
            {shortHash(a.inputs_hash)}
          </span>
        ) : (
          <span className="ac-muted">—</span>
        ),
    },
  ];

  return (
    <AutomationPanel
      title="Audit history"
      description="Every tool invocation recorded by the automation policy: ids, hashes and outcomes only — no note text, prompts or grades."
      testId="automation-audit"
      request={request}
      what="the audit history"
      isEmpty={(data) => data.length === 0}
      toolbar={
        <>
          <form className="ac-filter-row" role="search" aria-label="Audit filters" noValidate onSubmit={applyFilter}>
            <Field label="Filter by run" help="Run id from the Runs tab." error={filterError ?? undefined}>
              <Input
                type="number"
                min={1}
                inputMode="numeric"
                value={runInput}
                onChange={(e) => {
                  setRunInput(e.target.value);
                  setFilterError(null);
                }}
                placeholder="e.g. 3"
              />
            </Field>
            <Button type="submit" variant="secondary" size="sm">
              Apply filter
            </Button>
            {runFilter !== null && (
              <Button variant="ghost" size="sm" onClick={clearFilter}>
                Clear filter
              </Button>
            )}
          </form>
          <p className="ac-hint">
            The newest {FETCH_LIMIT} rows are loaded; pages show {PAGE_SIZE} at a time. Filter by run to see one run’s
            trail.
          </p>
        </>
      }
      empty={
        runFilter !== null
          ? {
              title: `No audit rows for run #${runFilter}`,
              description: 'No audited actions match this run id. Clear the filter to see all rows.',
              action: (
                <Button variant="secondary" onClick={clearFilter}>
                  Show all rows
                </Button>
              ),
            }
          : {
              title: 'No audit rows yet',
              description: 'Every tool invocation recorded by the automation policy appears here.',
              action: (
                <Link className="ds-btn ds-btn-secondary ds-btn-md" to="/automation?tab=workflows">
                  <span className="ds-btn-label">Open workflows</span>
                </Link>
              ),
            }
      }
    >
      {() => (
        <div className="ac-stack">
          <div className="ac-table">
            <Table<AuditOut>
              caption="Action audit"
              columns={columns}
              rows={shown}
              rowKey={(a) => a.id}
              density="comfortable"
            />
          </div>
          <Pagination
            page={current}
            pageCount={pageCount}
            onPageChange={setPage}
            summary={`Showing ${from}–${to} of ${rows.length}`}
          />
        </div>
      )}
    </AutomationPanel>
  );
}
