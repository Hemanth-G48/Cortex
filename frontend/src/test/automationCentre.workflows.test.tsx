import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '../data/errors';
import { WorkflowList } from '../components/automation/WorkflowList';
import type { AutomationCeilingOut, RuleOut, RunOut } from '../services/api';
import { WORKFLOWS } from '../components/automation/automationCentre';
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

const rule = (over: Partial<RuleOut> = {}): RuleOut => ({
  scope: 'workflow:daily_startup',
  enabled: true,
  max_level: 2,
  limits: {},
  updated_at: '2026-12-28T03:00:00',
  ...over,
});

/** Six default rule rows, one per frozen workflow key (decision 1 default levels). */
const sixRules = (): RuleOut[] =>
  WORKFLOWS.map((w) =>
    rule({ scope: `workflow:${w.key}`, enabled: w.defaultLevel > 0, max_level: w.defaultLevel }),
  );

const CEILING2: AutomationCeilingOut = { max_level: 2 };
const run = (over: Partial<RunOut> = {}): RunOut => ({
  id: 9,
  user_id: 1,
  workflow_key: 'daily_startup',
  trigger: 'user',
  request_text: null,
  status: 'queued',
  params: {},
  plan: [],
  progress: 0,
  step_count: 0,
  tool_calls: 0,
  lease_owner: null,
  lease_until: null,
  error_code: null,
  created_at: '2026-12-28T03:00:00',
  updated_at: '2026-12-28T03:00:00',
  steps: [],
  approvals: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  automationApi.workflows.mockResolvedValue(sixRules());
  automationApi.ceiling.mockResolvedValue(CEILING2);
  automationApi.rules.set.mockImplementation(async (scope: string, body: { enabled: boolean; max_level: number }) =>
    rule({ scope, enabled: body.enabled, max_level: body.max_level }),
  );
  automationApi.runs.create.mockResolvedValue(run());
});

afterEach(() => setOnline(true));

describe('WorkflowList (Automation Centre workflows tab)', () => {
  it('loads workflows and the ceiling once each and lists the six workflow rules with their defaults', async () => {
    renderAutomation(<WorkflowList />);
    expect(await screen.findByRole('heading', { name: /Daily Startup/ })).toBeInTheDocument();
    expect(automationApi.workflows).toHaveBeenCalledTimes(1);
    expect(automationApi.ceiling).toHaveBeenCalledTimes(1);
    expect(automationApi.rules.set).not.toHaveBeenCalled();
    expect(screen.getAllByRole('switch')).toHaveLength(6);
    const perm = screen.getByLabelText('Permission settings');
    expect(perm).toHaveTextContent('Operator ceiling: L2');
    expect(perm).toHaveTextContent('L3 is hidden until the operator raises AUTOMATION_MAX_LEVEL to 3');
    expect(within(perm).queryByText(/L3 — Pre-authorised/)).toBeNull();
    expect(screen.getByRole('heading', { name: /Second Brain Research/ })).toBeInTheDocument();
    expect(screen.getAllByText(/Safe default: L0 — Read only/)).toHaveLength(2);
  });

  it('hides L3 unless the owner raises the operator ceiling to 3', async () => {
    automationApi.ceiling.mockResolvedValue({ max_level: 3 });
    renderAutomation(<WorkflowList />);
    await screen.findByRole('heading', { name: /Daily Startup/ });
    expect(screen.getByLabelText('Permission settings')).toHaveTextContent(/L3 — Pre-authorised/);
    const select = screen.getByRole('combobox', { name: 'Max level for Daily Startup' });
    expect(within(select).getByRole('option', { name: 'L3 — Pre-authorised' })).toBeInTheDocument();
  });

  it('enable toggle sends PUT rules/{scope} with the current level and limits kept', async () => {
    automationApi.workflows.mockResolvedValue([
      rule({ scope: 'workflow:daily_startup', enabled: false, max_level: 1, limits: { l3_per_day: 5 } }),
      ...sixRules().slice(1),
    ]);
    renderAutomation(<WorkflowList />);
    const toggle = await screen.findByRole('switch', { name: 'Enable Daily Startup' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(automationApi.rules.set).toHaveBeenCalledWith('workflow:daily_startup', {
        enabled: true,
        max_level: 1,
        limits: { l3_per_day: 5 },
      }),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved Daily Startup: enabled, max L1 — Prepare', 'success', undefined));
  });

  it('max-level selector sends PUT rules/{scope} with the chosen level and keeps enabled/limits', async () => {
    automationApi.workflows.mockResolvedValue([
      rule({ scope: 'workflow:daily_startup', enabled: true, max_level: 2, limits: { cap: 4 } }),
      ...sixRules().slice(1),
    ]);
    renderAutomation(<WorkflowList />);
    const select = await screen.findByRole('combobox', { name: 'Max level for Daily Startup' });
    fireEvent.change(select, { target: { value: '0' } });
    await waitFor(() =>
      expect(automationApi.rules.set).toHaveBeenCalledWith('workflow:daily_startup', {
        enabled: true,
        max_level: 0,
        limits: { cap: 4 },
      }),
    );
  });

  it('a missing saved rule shows the least-privilege default (off, L0) and keeps every control usable', async () => {
    automationApi.workflows.mockResolvedValue(sixRules().slice(1));
    renderAutomation(<WorkflowList />);
    const toggle = await screen.findByRole('switch', { name: 'Enable Daily Startup' });
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Max level for Daily Startup' })).toHaveValue('0');
    expect(screen.getByText(/No saved rule yet, so the least-privilege default is off, L0/)).toBeInTheDocument();
  });

  it('surfaces a save failure with the server message in an error toast', async () => {
    automationApi.rules.set.mockRejectedValue(new ApiError({ kind: 'http', status: 422, detail: 'max_level above ceiling', message: 'API 422: max_level above ceiling' }));
    renderAutomation(<WorkflowList />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable Weekly Review' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("Couldn't save the workflow rule: max_level above ceiling", 'error', expect.anything()),
    );
  });

  it('shows a loading skeleton while the combined workflows+ceiling request is pending', async () => {
    const pending = deferred<RuleOut[]>();
    automationApi.workflows.mockReturnValue(pending.promise);
    renderAutomation(<WorkflowList />);
    expect(screen.getByText('Loading workflows…')).toBeInTheDocument();
    pending.resolve(sixRules());
    expect(await screen.findByRole('heading', { name: /Daily Startup/ })).toBeInTheDocument();
  });

  it('shows an empty state with a reload action when no workflows are registered', async () => {
    automationApi.workflows.mockResolvedValue([]);
    renderAutomation(<WorkflowList />);
    expect(await screen.findByText('No workflows are registered')).toBeInTheDocument();
    const before = automationApi.workflows.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Reload workflows' }));
    await waitFor(() => expect(automationApi.workflows.mock.calls.length).toBeGreaterThan(before));
  });

  it('shows an error state with Retry in plain words, never the raw API text', async () => {
    automationApi.workflows.mockRejectedValueOnce(new Error('API 500: boom'));
    renderAutomation(<WorkflowList />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load workflows");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.workflows.mockResolvedValue(sixRules());
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: /Daily Startup/ })).toBeInTheDocument();
  });

  it('shows the offline state when offline with nothing loaded', async () => {
    setOnline(false);
    automationApi.workflows.mockReturnValue(deferred<RuleOut[]>().promise);
    renderAutomation(<WorkflowList />);
    expect(await screen.findByTestId('automation-workflows-offline')).toHaveTextContent(/You're offline/);
    expect(screen.queryByText('Loading workflows…')).not.toBeInTheDocument();
  });

  it('keeps loaded data visible offline with an offline note and disabled controls', async () => {
    renderAutomation(<WorkflowList />);
    await screen.findByRole('heading', { name: /Daily Startup/ });
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-workflows-offline')).toHaveTextContent(/Showing the last data loaded/);
    expect(screen.getByRole('switch', { name: 'Enable Daily Startup' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
  });

  it('Start run opens a dialog; a chosen workflow posts only { workflow_key } and reports the returned status', async () => {
    renderAutomation(<WorkflowList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Workflow'), { target: { value: 'daily_startup' } });
    expect(within(dialog).queryByLabelText('Request')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(automationApi.runs.create).toHaveBeenCalledWith({ workflow_key: 'daily_startup' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Run #9 created — Queued', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Start run natural language posts { text } and validates that a workflow or request is given', async () => {
    renderAutomation(<WorkflowList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    expect(within(dialog).getByText('Choose a workflow or describe the run in words.')).toBeInTheDocument();
    expect(automationApi.runs.create).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Request'), { target: { value: '  Plan my day  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(automationApi.runs.create).toHaveBeenCalledWith({ text: 'Plan my day' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Start run keeps the dialog open and toasts the server message when the run cannot be created', async () => {
    automationApi.runs.create.mockRejectedValue(new ApiError({ kind: 'http', status: 503, detail: 'AI is turned off', message: 'API 503: AI is turned off' }));
    renderAutomation(<WorkflowList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Workflow'), { target: { value: 'weekly_review' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("Couldn't start the run: AI is turned off", 'error', expect.anything()),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('server default rows (updated_at null) show the least-privilege hint for every workflow', async () => {
    automationApi.workflows.mockResolvedValue(
      WORKFLOWS.map((w) => rule({ scope: `workflow:${w.key}`, enabled: false, max_level: 0, updated_at: null })),
    );
    renderAutomation(<WorkflowList />);
    await screen.findByRole('heading', { name: /Daily Startup/ });
    expect(screen.getAllByText(/No saved rule yet, so the least-privilege default is off, L0/)).toHaveLength(6);
    expect(screen.queryByText(/Scope workflow:/)).toBeNull();
  });

  it('saving caps a stored level above the operator ceiling to the ceiling', async () => {
    automationApi.workflows.mockResolvedValue([
      rule({ scope: 'workflow:daily_startup', enabled: false, max_level: 3, limits: {} }),
      ...sixRules().slice(1),
    ]);
    renderAutomation(<WorkflowList />);
    const toggle = await screen.findByRole('switch', { name: 'Enable Daily Startup' });
    expect(screen.getByText(/Saved level L3 is above the ceiling L2; saving any change will cap it/)).toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(automationApi.rules.set).toHaveBeenCalledWith('workflow:daily_startup', {
        enabled: true,
        max_level: 2,
        limits: {},
      }),
    );
  });

  it('Start run with a chosen workflow sends optional params JSON and rejects non-object params', async () => {
    renderAutomation(<WorkflowList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Workflow'), { target: { value: 'daily_startup' } });
    const params = within(dialog).getByLabelText('Parameters (JSON, optional)');
    fireEvent.change(params, { target: { value: '[1, 2]' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    expect(within(dialog).getByText(/Parameters must be a JSON object/)).toBeInTheDocument();
    expect(automationApi.runs.create).not.toHaveBeenCalled();

    fireEvent.change(params, { target: { value: '{"date": "2026-12-29"}' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
    await waitFor(() =>
      expect(automationApi.runs.create).toHaveBeenCalledWith({
        workflow_key: 'daily_startup',
        params: { date: '2026-12-29' },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
