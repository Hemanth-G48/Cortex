import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, FilterBar, Select, Table, type Column } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { RunOut, RunStatus } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import { RunDetail } from './RunDetail';
import { formatDateTime, formatWord, runStatus, workflowLabel } from './automationCentre';
import './automationCentre.css';

type RunFilter =
  | 'all'
  | Extract<RunStatus, 'running' | 'awaiting_approval' | 'completed' | 'completed_with_skips' | 'failed' | 'paused' | 'interrupted'>;

const FILTERS: { id: RunFilter; label: string }[] = [
  { id: 'all', label: 'All runs' },
  { id: 'running', label: 'Running' },
  { id: 'awaiting_approval', label: 'Awaiting approval' },
  { id: 'completed', label: 'Completed' },
  { id: 'completed_with_skips', label: 'Completed with skips' },
  { id: 'failed', label: 'Failed' },
  { id: 'paused', label: 'Paused' },
  { id: 'interrupted', label: 'Interrupted' },
];

/**
 * Runs tab (P9-G): list from `GET /automation/runs?status=` with a status filter, and the
 * RunDetail drawer (`GET /automation/runs/{id}`) opened per row.
 */
export function RunList() {
  const [filter, setFilter] = useState<RunFilter>('all');
  const [selected, setSelected] = useState<number | null>(null);
  const request = useRequest<RunOut[]>(
    ['automation', 'runs', filter],
    () => endpoints.automation.runs.list(filter === 'all' ? undefined : filter),
    { keepPreviousData: true },
  );
  const filterLabel = FILTERS.find((f) => f.id === filter)?.label ?? filter;

  const columns: Column<RunOut>[] = [
    { id: 'run', header: 'Run', numeric: true, width: '4.5rem', cell: (r) => `#${r.id}` },
    {
      id: 'workflow',
      header: 'Workflow',
      cell: (r) => (
        <span>
          <span>{workflowLabel(r.workflow_key)}</span>
          <span className="ac-cell-sub">{formatWord(r.trigger)}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (r) => {
        const st = runStatus(r.status);
        return <Badge tone={st.tone}>{st.label}</Badge>;
      },
    },
    {
      id: 'progress',
      header: 'Progress',
      numeric: true,
      cell: (r) => `${r.progress} of ${r.step_count} ${r.step_count === 1 ? 'step' : 'steps'}`,
    },
    { id: 'created', header: 'Created', cell: (r) => <span className="ac-num">{formatDateTime(r.created_at)}</span> },
    {
      id: 'details',
      header: <span className="ds-sr-only">Details</span>,
      headerLabel: 'Details',
      align: 'end',
      cell: (r) => (
        <Button variant="ghost" size="sm" aria-label={`Open run ${r.id}`} onClick={() => setSelected(r.id)}>
          Details
        </Button>
      ),
    },
  ];

  return (
    <>
      <AutomationPanel
        title="Workflow runs"
        description="Every run of the six workflow templates. Filter by status, then open a run for its steps, verification results and controls."
        testId="automation-runs"
        request={request}
        what="workflow runs"
        isEmpty={(runs) => runs.length === 0}
        toolbar={
          <FilterBar
            label="Run filters"
            activeCount={filter === 'all' ? 0 : 1}
            onClear={() => setFilter('all')}
          >
            <Select
              aria-label="Filter runs by status"
              value={filter}
              onChange={(e) => setFilter(e.target.value as RunFilter)}
            >
              {FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
          </FilterBar>
        }
        empty={
          filter === 'all'
            ? {
                title: 'No workflow runs yet',
                description: 'Start a run from the Workflows tab; its steps and progress appear here.',
                action: (
                  <Link className="ds-btn ds-btn-primary ds-btn-md" to="/automation?tab=workflows">
                    <span className="ds-btn-label">Go to Workflows</span>
                  </Link>
                ),
              }
            : {
                title: `No ${filterLabel.toLowerCase()} runs`,
                description: 'No runs match this status right now.',
                action: (
                  <Button variant="secondary" onClick={() => setFilter('all')}>
                    Show all runs
                  </Button>
                ),
              }
        }
      >
        {(runs) => (
          <div className="ac-stack">
            <div className="ac-table">
              <Table<RunOut>
                caption="Workflow runs table"
                columns={columns}
                rows={runs}
                rowKey={(r) => r.id}
                density="comfortable"
              />
            </div>
          </div>
        )}
      </AutomationPanel>
      <RunDetail runId={selected} onClose={() => setSelected(null)} />
    </>
  );
}
