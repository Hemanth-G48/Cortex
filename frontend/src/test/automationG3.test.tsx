import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { Workflows } from '../pages/Workflows';
import { AutomationJobs } from '../pages/automation/Jobs';
import { AgentRuns } from '../pages/automation/AgentRuns';
import { endpoints } from '../services/api';

// FE-G3: the Automation hub tabs. Jobs: Run now always asks first and says what the server said; the run log is read-only;
// planned Phase 9 items are text only. Agent runs: history with plan, budget, steps and cost. Data health: every
// write confirms or toasts, and a failed board is an error, never an empty list.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      automation: { jobs: vi.fn(), run: vi.fn() },
      jobs: { list: vi.fn(), get: vi.fn() },
      agents: { runs: vi.fn() },
      focus: { board: vi.fn(), start: vi.fn() },
      healthAudit: { audit: vi.fn(), rescan: vi.fn(), dismissMissing: vi.fn(), resolveOutdated: vi.fn(), archiveDuplicate: vi.fn() },
    },
  },
}));

type Fn = ReturnType<typeof vi.fn>;
const kb = (endpoints as unknown as {
  kb: {
    automation: { jobs: Fn; run: Fn };
    jobs: { list: Fn; get: Fn };
    agents: { runs: Fn };
    focus: { board: Fn; start: Fn };
    healthAudit: { audit: Fn; rescan: Fn; dismissMissing: Fn; resolveOutdated: Fn; archiveDuplicate: Fn };
  };
}).kb;

const toast = vi.fn();
const renderUi = (ui: React.ReactElement) =>
  render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ConfirmProvider>
    </ToastContext.Provider>,
  );

const JOBS = [
  { name: 'auto_tag', enabled: true, toggle: 'KB_AUTO_TAG_ENABLED', cap: 20, budget_kind: null, description: 'Seed rule tags and propose AI tags for dirty documents nightly.' },
  { name: 'auto_summary', enabled: false, toggle: 'KB_AUTO_SUMMARY_ENABLED', cap: 5, budget_kind: 'summary', description: 'Regenerate summaries for changed documents.' },
];
const job = (over: Record<string, unknown>) => ({
  id: 1, user_id: 1, job_type: 'auto', status: 'done', total_items: 4, processed_items: 4, error: null, ref_type: 'auto_tag', ref_id: null,
  created_at: '2026-12-28T01:00:00', finished_at: '2026-12-28T01:01:00', summary: { processed: 4, tags_added: 7 }, ...over,
});
const HISTORY = [job({ id: 9 }), job({ id: 8, job_type: 'scan', ref_type: null, summary: null })];

beforeEach(() => {
  vi.clearAllMocks();
  kb.automation.jobs.mockResolvedValue({ jobs: JOBS });
  kb.jobs.list.mockResolvedValue({ items: HISTORY, total: 2 });
  kb.jobs.get.mockResolvedValue(job({ id: 9, status: 'failed', error: 'embedding model missing' }));
  kb.automation.run.mockResolvedValue({ job: 'auto_tag', job_id: 10, status: 'queued' });
});

describe('Auto-run jobs tab', () => {
  it('loads each source once and lists the jobs with their last run', async () => {
    renderUi(<AutomationJobs />);
    expect(await screen.findByText('auto_tag', { selector: 'h3' })).toBeInTheDocument();
    expect(kb.automation.jobs).toHaveBeenCalledTimes(1);
    expect(kb.jobs.list).toHaveBeenCalledTimes(1);
    expect(kb.jobs.get).not.toHaveBeenCalled();
    const card = screen.getByRole('heading', { name: 'auto_tag' }).closest('li') as HTMLElement;
    expect(within(card).getAllByText('On').length).toBeGreaterThan(0); // badge + "Background runs" line
    expect(within(card).getByText(/tags added 7/)).toBeInTheDocument();
    expect(within(card).getByText('20 per run')).toBeInTheDocument();
    // The scan job belongs to Second Brain: only auto-run jobs are in the run log.
    const table = screen.getByRole('table', { name: 'Recent auto-run jobs' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
  });

  it('Run now asks first, then runs the job once and says it is running', async () => {
    renderUi(<AutomationJobs />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run auto_tag now' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Seed rule tags/)).toBeInTheDocument();
    expect(within(dialog).getByText(/at most 20 items/)).toBeInTheDocument();
    // Cancel: nothing is sent.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(kb.automation.run).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run auto_tag now' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Run once' }));
    await waitFor(() => expect(kb.automation.run).toHaveBeenCalledWith({ mode: 'one', name: 'auto_tag', force: true }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/auto_tag.*running in the background/), 'success'));
    // The log is re-read after the run was queued.
    await waitFor(() => expect(kb.jobs.list.mock.calls.length).toBeGreaterThan(1));
  });

  it('a job that is off says so in the confirmation, and a skipped run is a warning, not a success', async () => {
    kb.automation.run.mockResolvedValue({ job: 'auto_summary', skipped: true, reason: 'KB_AUTO_SUMMARY_ENABLED is disabled (default off)' });
    renderUi(<AutomationJobs />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run auto_summary now' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/even though it is off for background runs/)).toBeInTheDocument();
    expect(within(dialog).getByText(/daily AI budget \(summary\)/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run once' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/did not run: KB_AUTO_SUMMARY_ENABLED/), 'warning'));
    expect(toast).not.toHaveBeenCalledWith(expect.anything(), 'success');
  });

  it('Run enabled jobs lists only the jobs that are on and runs them with force off', async () => {
    kb.automation.run.mockResolvedValue({ results: [{ job: 'auto_tag', job_id: 11, status: 'queued' }, { job: 'auto_summary', skipped: true, reason: 'disabled' }], count: 2 });
    renderUi(<AutomationJobs />);
    fireEvent.click(await screen.findByRole('button', { name: /Run enabled jobs \(1\)/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Runs once: auto_tag\./)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run enabled jobs' }));
    await waitFor(() => expect(kb.automation.run).toHaveBeenCalledWith({ mode: 'all', force: false }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Started 1 job; 1 skipped/), 'success'));
  });

  it('with no job on, Run enabled jobs is disabled and says why', async () => {
    kb.automation.jobs.mockResolvedValue({ jobs: [{ ...JOBS[1] }] });
    renderUi(<AutomationJobs />);
    const button = await screen.findByRole('button', { name: 'No jobs are On' });
    expect(button).toBeDisabled();
  });

  it('a failed job list is an error with Retry, in plain words', async () => {
    kb.automation.jobs.mockRejectedValue(new Error('API 500: boom'));
    renderUi(<AutomationJobs />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent(/Couldn't load auto-run jobs/);
    expect(alert).not.toHaveTextContent(/API 500/);
    kb.automation.jobs.mockResolvedValue({ jobs: JOBS });
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'auto_tag' })).toBeInTheDocument();
  });

  it('a run opens in a drawer with its error', async () => {
    renderUi(<AutomationJobs />);
    fireEvent.click(await screen.findByRole('button', { name: 'Details of auto_tag run 9' }));
    expect(await screen.findByText('embedding model missing')).toBeInTheDocument();
    expect(kb.jobs.get).toHaveBeenCalledWith(9);
    expect(within(screen.getByRole('dialog')).getByText('Failed')).toBeInTheDocument();
  });

  it('planned Phase 9 items are plain text: no buttons, no pretend controls', async () => {
    renderUi(<AutomationJobs />);
    const planned = await screen.findByRole('region', { name: 'Not available yet' });
    expect(within(planned).getByText('Approvals inbox')).toBeInTheDocument();
    expect(within(planned).getByText('Execution history with retry and cancel')).toBeInTheDocument();
    expect(within(planned).queryAllByRole('button')).toHaveLength(0);
    // It states what the jobs cannot do.
    expect(screen.getByRole('region', { name: 'What auto-run jobs can and cannot do' })).toHaveTextContent(/paused, cancelled or retried once started/i);
  });
});

const RUN = {
  id: 3, request: 'Prepare me for the algebra exam', status: 'done',
  plan: [
    { agent: 'retriever', inputs: {}, expected_output: 'vault excerpts', budget: 0 },
    { agent: 'tutor', inputs: {}, expected_output: 'cited answer', budget: 1 },
  ],
  steps: [
    { agent: 'retriever', status: 'ok', output: { items: [] }, latency_ms: 12 },
    { agent: 'tutor', status: 'fallback', output: { answer: 'x' }, latency_ms: 1500 },
  ],
  result: 'Start with factorising.', latency_ms: 1600, cost_estimate: 0.00016, created_at: '2026-12-28T02:00:00',
};

describe('Agent runs tab', () => {
  it('lists runs from one request and opens plan, budget, steps and cost', async () => {
    kb.agents.runs.mockResolvedValue({ items: [RUN] });
    renderUi(<AgentRuns />);
    expect(await screen.findByText('Prepare me for the algebra exam')).toBeInTheDocument();
    expect(kb.agents.runs).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Details of agent run 3' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Up to 1 AI call')).toBeInTheDocument();
    expect(within(dialog).getByText('No AI budget')).toBeInTheDocument();
    // A fallback step says so in words, not only in colour.
    expect(within(dialog).getByText('Fallback: no AI budget left')).toBeInTheDocument();
    expect(within(dialog).getByText('Start with factorising.')).toBeInTheDocument();
    expect(within(dialog).getByText('0.000160')).toBeInTheDocument();
  });

  it('shows an empty state that points at where runs start, and states the limits', async () => {
    kb.agents.runs.mockResolvedValue({ items: [] });
    renderUi(<AgentRuns />);
    expect(await screen.findByText('No agent runs yet')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What an agent run can and cannot do' })).toHaveTextContent(/cannot.*Edit or delete your notes/s);
  });

  it('a failed history load is an error with Retry', async () => {
    kb.agents.runs.mockRejectedValue(new Error('API 503'));
    renderUi(<AgentRuns />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent(/Couldn't load agent runs/);
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

const BOARD = {
  subjects: [], at_risk_count: 1, exam_approaching: [], total_subjects: 1,
  recommendations: [{ topic_id: 7, topic_name: 'Factorising', ready: true, reasons: { weakness: 0.5, due_reviews: 0.2, concept_gaps: 0.1, exam_proximity: 0.9 }, subject_readiness: { readiness: 0.4, at_risk: true, exam_days_until: 5 } }],
};
const AUDIT = {
  health: { score: 56, document_count: 74, edge_count: 12, dead_links: 0, orphans: 3, stale_notes: 0, unindexed_files: 0 },
  counts: { missing_notes: 1, outdated_notes: 1, duplicates: 1, low_quality: 1 },
  sections: {
    missing_notes: [{ id: 1, concept_id: null, concept: 'Quadratics', reason: 'studied, no note', outline: [], linked_material_ids: [], status: 'suggested' }],
    outdated_notes: [{ id: 2, document_id: 20, title: 'Old chemistry notes', reason: 'stale', evidence: null, status: 'open', created_at: null }],
    duplicates: [{ document_id: 30, duplicate_of_id: 31, similarity: 0.93, method: 'embedding', title: 'Algebra copy', duplicate_of_title: 'Algebra' }],
    low_quality: [{ document_id: 40, title: 'scratch', doc_type: 'md', score: 15, components: {}, suggestions: 0 }],
  },
  scanned_at: '2026-12-28T00:00:00',
};

describe('Data health tab', () => {
  beforeEach(() => {
    kb.focus.board.mockResolvedValue(BOARD);
    kb.healthAudit.audit.mockResolvedValue(AUDIT);
    kb.healthAudit.dismissMissing.mockResolvedValue({ id: 1, status: 'dismissed' });
    kb.healthAudit.resolveOutdated.mockResolvedValue({ id: 2, document_id: 20, status: 'dismissed' });
    kb.healthAudit.archiveDuplicate.mockResolvedValue({ ok: true });
    kb.healthAudit.rescan.mockResolvedValue({ ok: true, created_outdated: 2, health_score: 61 });
    kb.focus.start.mockResolvedValue({ ok: true, session: { id: 1, duration_mins: 25, practice_task: 'Do 5 factorising questions' } });
  });

  it('reads the board and the audit once each, with status in words', async () => {
    renderUi(<Workflows />);
    expect(await screen.findByText('Factorising')).toBeInTheDocument();
    expect(await screen.findByText('Quadratics')).toBeInTheDocument();
    expect(kb.focus.board).toHaveBeenCalledTimes(1);
    expect(kb.healthAudit.audit).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Needs attention')).toBeInTheDocument(); // score 56: a word, not only a colour
    expect(screen.getByText('Ready')).toBeInTheDocument();
  });

  it('a failed study board is an error, not "no recommendations"', async () => {
    kb.focus.board.mockRejectedValue(new Error('API 500'));
    renderUi(<Workflows />);
    expect(await screen.findByText("Couldn't load the study board", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText('No study recommendations yet')).not.toBeInTheDocument();
  });

  it('Study now starts a session and toasts what the server returned', async () => {
    renderUi(<Workflows />);
    fireEvent.click(await screen.findByRole('button', { name: 'Study Factorising now' }));
    await waitFor(() => expect(kb.focus.start).toHaveBeenCalledWith(7));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Started a 25-minute session: Do 5 factorising questions/), 'success', undefined));
  });

  it('dismissing a gap and a flag calls the API and confirms in a toast', async () => {
    renderUi(<Workflows />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss note gap Quadratics' }));
    await waitFor(() => expect(kb.healthAudit.dismissMissing).toHaveBeenCalledWith(1));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss flag on Old chemistry notes' }));
    await waitFor(() => expect(kb.healthAudit.resolveOutdated).toHaveBeenCalledWith(2, 'dismissed'));
    expect(toast).toHaveBeenCalledWith('Dismissed the note gap “Quadratics”', 'success', undefined);
  });

  it('archiving a duplicate asks first; cancel sends nothing', async () => {
    renderUi(<Workflows />);
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Algebra copy' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/looks like a copy of “Algebra”/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(kb.healthAudit.archiveDuplicate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Archive Algebra copy' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(kb.healthAudit.archiveDuplicate).toHaveBeenCalledWith(30));
  });

  it('Re-scan reports the new score and refreshes the audit', async () => {
    renderUi(<Workflows />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-scan' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Re-scanned the vault: health score 61/100, 2 new outdated-note flags', 'success', undefined));
    await waitFor(() => expect(kb.healthAudit.audit.mock.calls.length).toBeGreaterThan(1));
  });
});
