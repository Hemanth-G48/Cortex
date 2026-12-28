import { useState } from 'react';
import { Badge, Button, Drawer, SectionHeader, Table, type Column, type Tone } from '../../design/ui';
import { RefreshCw } from '../../design/icons';
import { PageState } from '../../app/PageState';
import { AgentRules } from '../../components/automation/InfoPanels';
import { agentRunId, useAgentRuns } from '../../components/automation/automationData';
import { formatDateTime, jobStatus } from '../../components/automation/format';
import type { KbAgentRun } from '../../services/api';
import '../../components/automation/automation.css';

const SHOWN = 20;
const OUTPUT_LIMIT = 2000;

const latency = (ms: number | null | undefined): string => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const cost = (c: number | null | undefined): string => (c == null ? '—' : c.toFixed(6));

/** A step's status in words: ok, fallback (the AI budget was used up, so the deterministic version ran) or failed. */
const stepStatus = (s: string | undefined): { label: string; tone: Tone } =>
  s === 'ok' ? { label: 'OK', tone: 'success' }
    : s === 'fallback' ? { label: 'Fallback: no AI budget left', tone: 'warning' }
      : s === 'failed' ? { label: 'Failed', tone: 'danger' }
        : { label: s ?? 'Unknown', tone: 'neutral' };

const budgetText = (b: number | undefined): string => (b ? `Up to ${b} AI call${b === 1 ? '' : 's'}` : 'No AI budget');

const outputText = (o: unknown): string => {
  const text = JSON.stringify(o, null, 2) ?? '';
  return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… (shortened)` : text;
};

const RunDetail = ({ run }: { run: KbAgentRun }) => {
  const s = jobStatus(run.status ?? 'unknown');
  const plan = run.plan ?? [];
  const steps = run.steps ?? [];
  return (
    <div className="au-detail">
      <dl className="au-facts">
        <dt>Status</dt><dd><Badge tone={s.tone}>{s.label}</Badge></dd>
        <dt>Started</dt><dd className="au-num">{formatDateTime(run.created_at)}</dd>
        <dt>Time taken</dt><dd className="au-num">{latency(run.latency_ms)}</dd>
        <dt>Cost estimate</dt><dd className="au-num">{cost(run.cost_estimate)}</dd>
      </dl>
      <div>
        <h3 className="ds-title-card">Request</h3>
        <p className="au-note au-request">{run.request}</p>
      </div>
      {plan.length > 0 && (
        <div>
          <h3 className="ds-title-card">Plan and budget</h3>
          <ol className="au-steps" aria-label="Plan">
            {plan.map((p, i) => (
              <li key={`${p.agent}-${i}`} className="au-step">
                <span className="au-step-head">
                  <span className="au-step-name">{i + 1}. {p.agent}</span>
                  <Badge tone="neutral" icon={false}>{budgetText(p.budget)}</Badge>
                </span>
                {p.expected_output && <span className="au-row-meta">Expected: {p.expected_output}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
      {steps.length > 0 && (
        <div>
          <h3 className="ds-title-card">Steps</h3>
          <ol className="au-steps" aria-label="Steps">
            {steps.map((st, i) => {
              const ss = stepStatus(st.status);
              return (
                <li key={`${st.agent}-${i}`} className="au-step">
                  <span className="au-step-head">
                    <span className="au-step-name">{i + 1}. {st.agent}</span>
                    <Badge tone={ss.tone}>{ss.label}</Badge>
                    <span className="au-row-meta au-num">{latency(st.latency_ms)}</span>
                  </span>
                  {st.error && <p className="au-error">{st.error}</p>}
                  {st.output && Object.keys(st.output).length > 0 && (
                    <details>
                      <summary className="au-link">Show output</summary>
                      <pre className="au-pre">{outputText(st.output)}</pre>
                    </details>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      <div>
        <h3 className="ds-title-card">Result</h3>
        {run.result ? <pre className="au-pre">{run.result}</pre> : <p className="au-note">The run recorded no result text.</p>}
      </div>
    </div>
  );
};

/** Automation hub, Agent runs tab: history of multi-agent runs with plan, steps, time and cost. Read-only. */
export const AgentRuns = () => {
  const runs = useAgentRuns();
  const [openId, setOpenId] = useState<number | null>(null);
  const open = (runs.data ?? []).find((r) => agentRunId(r) === openId);

  const columns: Column<KbAgentRun>[] = [
    { id: 'request', header: 'Request', cell: (r) => <span className="au-cell-wrap au-request">{r.request}</span> },
    { id: 'status', header: 'Status', cell: (r) => { const s = jobStatus(r.status ?? 'unknown'); return <Badge tone={s.tone}>{s.label}</Badge>; } },
    { id: 'steps', header: 'Steps', numeric: true, cell: (r) => (r.steps ?? r.plan ?? []).length },
    { id: 'time', header: 'Time', numeric: true, cell: (r) => latency(r.latency_ms) },
    { id: 'cost', header: 'Cost estimate', numeric: true, cell: (r) => cost(r.cost_estimate) },
    { id: 'started', header: 'Started', cell: (r) => <span className="au-num">{formatDateTime(r.created_at)}</span> },
    {
      id: 'details',
      header: <span className="ds-sr-only">Details</span>,
      headerLabel: 'Details',
      align: 'end',
      cell: (r) => {
        const id = agentRunId(r);
        return id === null ? null : <Button variant="ghost" size="sm" aria-label={`Details of agent run ${id}`} onClick={() => setOpenId(id)}>Details</Button>;
      },
    },
  ];

  return (
    <div className="au-page">
      <p className="au-intro">
        An agent run turns one request into a short plan, runs each step with a specialist (retriever, scheduler, quizzer, tutor,
        summariser, health checker, memory) and records the whole run here.
      </p>

      <section className="au-section" aria-label="Agent runs">
        <SectionHeader
          level={2}
          title={`Agent runs${runs.data ? ` (${runs.data.length})` : ''}`}
          description="Newest first. Each run is scoped to your account and limited by the daily AI budget."
          actions={
            <Button variant="secondary" size="sm" leadingIcon={<RefreshCw size={14} aria-hidden="true" />} loading={runs.isFetching} onClick={runs.reload}>
              Refresh
            </Button>
          }
        />
        <PageState
          request={runs}
          what="agent runs"
          empty={{ title: 'No agent runs yet', description: 'Runs you start from Second Brain › Library › Agents are recorded here with their plan, steps and cost.' }}
        >
          {(list) => (
            <div className="au-table">
              <Table caption="Agent runs" columns={columns} rows={list.slice(0, SHOWN)} rowKey={(r) => agentRunId(r) ?? r.request} density="comfortable" />
            </div>
          )}
        </PageState>
      </section>

      <AgentRules />

      <Drawer
        open={openId !== null && !!open}
        title={`Agent run ${openId ?? ''}`}
        description="Plan, steps, time and estimated cost of one run."
        size="lg"
        onClose={() => setOpenId(null)}
        footer={<Button variant="secondary" onClick={() => setOpenId(null)}>Close</Button>}
      >
        {open && <RunDetail run={open} />}
      </Drawer>
    </div>
  );
};
