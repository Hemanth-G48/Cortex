import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { RunDetail } from '../components/automation/RunDetail';
import { RunList } from '../components/automation/RunList';
import { resetRequestCache } from '../data/testing';
import type { RunOut, StepOut } from '../services/api';
import { automationApi, deferred, renderAutomation, setOnline, toast } from './automationCentreHarness';

vi.mock('../services/api', () => ({
  endpoints: {
    automation: {
      workflows: vi.fn(),
      ceiling: vi.fn(),
      rules: { list: vi.fn(), set: vi.fn() },
      runs: { list: vi.fn(), get: vi.fn(), create: vi.fn(), pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retry: vi.fn() },
      approvals: { list: vi.fn(), approve: vi.fn(), reject: vi.fn() },
      audit: { list: vi.fn() },
      events: { list: vi.fn(), retry: vi.fn() },
    },
  },
}));

const HASH = 'h'.repeat(64);

const step = (over: Partial<StepOut> = {}): StepOut => ({
  id: 11,
  user_id: 1,
  run_id: 3,
  ordinal: 1,
  tool: 'context.bundle',
  level: 0,
  inputs: {},
  inputs_hash: HASH,
  template_version_hash: 't'.repeat(16),
  idempotency_key: 'k'.repeat(16),
  status: 'done',
  result: null,
  verified: { expected: { rows: 2 }, observed: { rows: 2 }, ok: true },
  attempts: 1,
  started_at: '2026-12-28T03:00:05',
  finished_at: '2026-12-28T03:00:06',
  ...over,
});

const run = (over: Partial<RunOut> = {}): RunOut => ({
  id: 3,
  user_id: 1,
  workflow_key: 'daily_startup',
  trigger: 'user',
  request_text: null,
  status: 'running',
  params: {},
  plan: [],
  progress: 2,
  step_count: 4,
  tool_calls: 3,
  lease_owner: null,
  lease_until: null,
  error_code: null,
  created_at: '2026-12-28T03:00:00',
  updated_at: '2026-12-28T03:01:00',
  steps: [],
  approvals: [],
  ...over,
});

const STEPS: StepOut[] = [
  step(),
  step({
    id: 12,
    ordinal: 2,
    tool: 'plan.apply_day',
    level: 2,
    status: 'failed',
    verified: { expected: { rows: 2 }, observed: { rows: 0 }, ok: false },
  }),
  step({ id: 13, ordinal: 3, tool: 'exam.progress', status: 'pending', verified: null, attempts: 0 }),
];

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  automationApi.runs.list.mockResolvedValue([run()]);
  automationApi.runs.get.mockResolvedValue(run({ steps: STEPS }));
  automationApi.runs.pause.mockResolvedValue(run({ status: 'paused' }));
  automationApi.runs.resume.mockResolvedValue(run({ status: 'running' }));
  automationApi.runs.cancel.mockResolvedValue(run({ status: 'cancelled' }));
  automationApi.runs.retry.mockResolvedValue(run({ status: 'queued' }));
});

afterEach(() => setOnline(true));

describe('RunList (Automation Centre runs tab)', () => {
  it('loads the run list once with no status filter and shows workflow, status and progress', async () => {
    renderAutomation(<RunList />);
    expect(await screen.findByText('Daily Startup')).toBeInTheDocument();
    expect(automationApi.runs.list).toHaveBeenCalledTimes(1);
    expect(automationApi.runs.list.mock.calls[0][0]).toBeUndefined();
    const region = screen.getByRole('region', { name: 'Workflow runs table' });
    expect(within(region).getByText('Running')).toBeInTheDocument();
    expect(within(region).getByText('2 of 4 steps')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Open run 3' })).toBeInTheDocument();
    expect(automationApi.runs.get).not.toHaveBeenCalled();
  });

  it('the status filter re-reads GET runs?status= with the chosen status', async () => {
    automationApi.runs.list.mockImplementation(async (status?: string) =>
      status === 'failed'
        ? [run({ id: 4, workflow_key: 'weekly_review', status: 'failed', progress: 1, step_count: 2 })]
        : [run()],
    );
    renderAutomation(<RunList />);
    await screen.findByText('Daily Startup');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter runs by status' }), { target: { value: 'failed' } });
    await waitFor(() => expect(automationApi.runs.list).toHaveBeenCalledWith('failed'));
    expect(await screen.findByText('Weekly Review')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Workflow runs table' });
    expect(within(region).getByText('Failed')).toBeInTheDocument();
    // Clear filters resets to all runs (no status param).
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters (1)' }));
    await waitFor(() => expect(automationApi.runs.list.mock.calls.at(-1)?.[0]).toBeUndefined());
  });

  it('opens a run in the detail drawer and shows steps with verify outcomes (ok, failed, not verified)', async () => {
    renderAutomation(<RunList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open run 3' }));
    await waitFor(() => expect(automationApi.runs.get).toHaveBeenCalledWith(3));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Run #3')).toBeInTheDocument();
    expect(within(dialog).getByText('Daily Startup')).toBeInTheDocument();
    const bar = within(dialog).getByRole('progressbar', { name: 'Run progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '2');
    expect(bar).toHaveAttribute('aria-valuemax', '4');
    expect(within(dialog).getByText('2 of 4 steps done')).toBeInTheDocument();
    expect(within(dialog).getByText('context.bundle')).toBeInTheDocument();
    expect(within(dialog).getByText('plan.apply_day')).toBeInTheDocument();
    const table = within(dialog).getByRole('region', { name: 'Steps of run #3' });
    expect(within(table).getByText('Verified')).toBeInTheDocument();
    expect(within(table).getAllByText('Expected: {"rows":2}')).toHaveLength(2);
    expect(within(table).getByText('Verify failed')).toBeInTheDocument();
    expect(within(table).getByText('Observed: {"rows":0}')).toBeInTheDocument();
    expect(within(table).getByText('Not verified')).toBeInTheDocument();
    expect(within(dialog).getByText('Steps (3)')).toBeInTheDocument();
  });

  it('shows empty states for the list (all and filtered) with a way forward', async () => {
    automationApi.runs.list.mockResolvedValue([]);
    renderAutomation(<RunList />);
    expect(await screen.findByText('No workflow runs yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Workflows' })).toHaveAttribute('href', '/automation?tab=workflows');
    // A filtered empty view names the filter and offers Show all runs.
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter runs by status' }), { target: { value: 'failed' } });
    expect(await screen.findByText('No failed runs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all runs' }));
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Filter runs by status' }) as HTMLSelectElement).value).toBe('all'),
    );
  });

  it('shows a loading skeleton, an error with Retry, and the offline state', async () => {
    const pending = deferred<RunOut[]>();
    automationApi.runs.list.mockReturnValue(pending.promise);
    const loading = renderAutomation(<RunList />);
    expect(screen.getByText('Loading workflow runs…')).toBeInTheDocument();
    loading.unmount();
    resetRequestCache();

    automationApi.runs.list.mockRejectedValueOnce(new Error('API 500: boom'));
    const errored = renderAutomation(<RunList />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load workflow runs");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.runs.list.mockResolvedValue([run()]);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Daily Startup')).toBeInTheDocument();
    errored.unmount();
    resetRequestCache();

    setOnline(false);
    automationApi.runs.list.mockReturnValue(deferred<RunOut[]>().promise);
    renderAutomation(<RunList />);
    expect(await screen.findByTestId('automation-runs-offline')).toHaveTextContent(/You're offline/);
  });

  it('keeps loaded runs visible offline with an offline note', async () => {
    renderAutomation(<RunList />);
    await screen.findByText('Daily Startup');
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-runs-offline')).toHaveTextContent(/Showing the last data loaded/);
  });
});

describe('RunDetail controls (P9-G)', () => {
  const openDetail = async (fixture: RunOut) => {
    automationApi.runs.get.mockResolvedValue(fixture);
    const onClose = vi.fn();
    const result = renderAutomation(<RunDetail runId={fixture.id} onClose={onClose} />);
    const dialog = await screen.findByRole('dialog');
    return { dialog, onClose, ...result };
  };

  it('a running run offers Pause and Cancel; Pause calls POST /runs/{id}/pause and toasts the returned status', async () => {
    const { dialog } = await openDetail(run({ status: 'running' }));
    expect(within(dialog).getByRole('button', { name: 'Pause run 3' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel run 3' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Resume run 3' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Retry run 3' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause run 3' }));
    await waitFor(() => expect(automationApi.runs.pause).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Run #3 paused — Paused', 'success', undefined));
  });

  it('a paused run offers Resume and Cancel; Resume calls POST /runs/{id}/resume', async () => {
    const { dialog } = await openDetail(run({ status: 'paused' }));
    expect(within(dialog).queryByRole('button', { name: 'Pause run 3' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resume run 3' }));
    await waitFor(() => expect(automationApi.runs.resume).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Run #3 resumed — Running', 'success', undefined));
  });

  it('an interrupted run offers Resume (it is not cancellable in the state machine)', async () => {
    const { dialog } = await openDetail(run({ status: 'interrupted' }));
    expect(within(dialog).getByRole('button', { name: 'Resume run 3' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Pause run 3' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Cancel run 3' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Retry run 3' })).toBeNull();
  });

  it('a failed run offers Retry; Retry calls POST /runs/{id}/retry', async () => {
    const { dialog } = await openDetail(run({ status: 'failed', error_code: 'verify_failed' }));
    expect(within(dialog).getByText('verify_failed')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry run 3' }));
    await waitFor(() => expect(automationApi.runs.retry).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Run #3 retried — Queued', 'success', undefined));
  });

  it('Cancel asks first: Keep running sends nothing; confirming calls POST /runs/{id}/cancel', async () => {
    const { dialog } = await openDetail(run({ status: 'running' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel run 3' }));
    const promptText = await screen.findByText('Cancel run #3?');
    const prompt = promptText.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep running' }));
    await waitFor(() => expect(screen.queryByText('Cancel run #3?')).not.toBeInTheDocument());
    expect(automationApi.runs.cancel).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel run 3' }));
    const again = (await screen.findByText('Cancel run #3?')).closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(again).getByRole('button', { name: 'Cancel run' }));
    await waitFor(() => expect(automationApi.runs.cancel).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Run #3 cancelled — Cancelled', 'success', undefined));
  });

  it('a completed run says no run controls are available and lists its steps', async () => {
    const { dialog } = await openDetail(run({ status: 'completed', progress: 4, step_count: 4, steps: STEPS }));
    expect(within(dialog).getByText('No run controls are available for status Completed.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Run controls' })).toBeNull();
    expect(within(dialog).getByRole('region', { name: 'Steps of run #3' })).toBeInTheDocument();
    expect(within(dialog).getByText('Steps (3)')).toBeInTheDocument();
  });

  it('explains when the run has no recorded steps yet and when the detail is unavailable', async () => {
    const { dialog, unmount } = await openDetail(run({ steps: [] }));
    expect(within(dialog).getByText('No steps recorded yet')).toBeInTheDocument();
    unmount();
    resetRequestCache();

    automationApi.runs.get.mockRejectedValue(new Error('API 500: boom'));
    renderAutomation(<RunDetail runId={3} onClose={() => {}} />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load this run");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.runs.get.mockResolvedValue(run({ steps: [] }));
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Daily Startup')).toBeInTheDocument();
  });

  it('shows the loading skeleton, the offline state with nothing loaded, and disables controls offline with data', async () => {
    const pending = deferred<RunOut>();
    automationApi.runs.get.mockReturnValue(pending.promise);
    setOnline(false);
    const offline = renderAutomation(<RunDetail runId={3} onClose={() => {}} />);
    expect(await screen.findByTestId('run-detail-offline')).toHaveTextContent(/You're offline/);
    offline.unmount();
    resetRequestCache();

    setOnline(true);
    automationApi.runs.get.mockReturnValue(deferred<RunOut>().promise);
    const loading = renderAutomation(<RunDetail runId={3} onClose={() => {}} />);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('[aria-busy="true"]')).toBeTruthy();
    loading.unmount();
    resetRequestCache();

    automationApi.runs.get.mockResolvedValue(run({ status: 'running' }));
    const shown = renderAutomation(<RunDetail runId={3} onClose={() => {}} />);
    const loaded = await screen.findByRole('dialog');
    await within(loaded).findByRole('button', { name: 'Pause run 3' });
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('run-detail-offline')).toHaveTextContent(/Showing the last data loaded/);
    expect(within(loaded).getByRole('button', { name: 'Pause run 3' })).toBeDisabled();
    shown.unmount();
  });

  it('a queued run offers only Cancel (queued -> cancelled is the only control edge)', async () => {
    const { dialog } = await openDetail(run({ status: 'queued' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel run 3' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Pause run 3' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Resume run 3' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Retry run 3' })).toBeNull();
  });

  it('a paused run offers Resume but not Cancel (the server refuses cancel from paused)', async () => {
    const { dialog } = await openDetail(run({ status: 'paused' }));
    expect(within(dialog).getByRole('button', { name: 'Resume run 3' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Cancel run 3' })).toBeNull();
  });

  it('an awaiting-approval run points to the Approvals tab instead of offering run controls', async () => {
    const { dialog } = await openDetail(run({ status: 'awaiting_approval' }));
    expect(within(dialog).queryByRole('group', { name: 'Run controls' })).toBeNull();
    const approvals = within(dialog).getByRole('link', { name: 'Open the Approvals tab' });
    expect(approvals).toHaveAttribute('href', '/automation?tab=approvals');
  });
});
