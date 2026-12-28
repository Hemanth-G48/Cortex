import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '../data/errors';
import { resetRequestCache } from '../data/testing';
import { ApprovalQueue } from '../components/automation/ApprovalQueue';
import type { ApprovalOut } from '../services/api';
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

const HASH = 'a'.repeat(64);
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;
const approval = (over: Partial<ApprovalOut> = {}): ApprovalOut => ({
  id: 5,
  user_id: 1,
  run_id: 3,
  step_id: 7,
  tool: 'plan.apply_day',
  level: 2,
  inputs_hash: HASH,
  inputs: { date: '2026-12-28', keep_locked: true },
  status: 'pending',
  decided_at: null,
  expires_at: inAnHour(),
  decided_by: 'none',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  automationApi.approvals.list.mockResolvedValue([approval()]);
  automationApi.approvals.approve.mockResolvedValue(approval({ status: 'approved', decided_at: '2026-12-28T03:05:00', decided_by: 'user' }));
  automationApi.approvals.reject.mockResolvedValue(approval({ status: 'rejected', decided_at: '2026-12-28T03:06:00', decided_by: 'user' }));
});

afterEach(() => setOnline(true));

describe('ApprovalQueue (Automation Centre approvals tab)', () => {
  it('loads pending approvals once and previews the exact stored inputs, expiry and hash', async () => {
    renderAutomation(<ApprovalQueue />);
    expect(await screen.findByText('plan.apply_day')).toBeInTheDocument();
    expect(automationApi.approvals.list).toHaveBeenCalledTimes(1);
    expect(automationApi.approvals.list).toHaveBeenCalledWith('pending');
    expect(screen.getByText('#' + '3')).toBeInTheDocument();
    expect(screen.getByText(HASH)).toBeInTheDocument();
    const json = screen.getByLabelText('Stored inputs for plan.apply_day in run 3');
    expect(json).toHaveTextContent('"date": "2026-12-28"');
    expect(json).toHaveTextContent('"keep_locked": true');
    expect(screen.getByText(/Single use: approving runs these stored inputs once/)).toBeInTheDocument();
  });

  it('Approve asks first (cancel sends nothing), then sends only { id, inputs_hash } and toasts the server status', async () => {
    renderAutomation(<ApprovalQueue />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve plan.apply_day for run 3' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/exactly what runs/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(automationApi.approvals.approve).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Approve plan.apply_day for run 3' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(automationApi.approvals.approve).toHaveBeenCalledWith(5, { id: 5, inputs_hash: HASH }),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Approved plan.apply_day for run #3 — Approved', 'success', undefined),
    );
  });

  it('Reject asks first, sends only { id, inputs_hash }, and says the step is skipped', async () => {
    renderAutomation(<ApprovalQueue />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject plan.apply_day for run 3' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/step is skipped and nothing runs/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() =>
      expect(automationApi.approvals.reject).toHaveBeenCalledWith(5, { id: 5, inputs_hash: HASH }),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Rejected plan.apply_day for run #3 — Rejected', 'success', undefined),
    );
  });

  it('names a server 409 refusal inline and in the error toast', async () => {
    automationApi.approvals.approve.mockRejectedValue(
      new ApiError({ kind: 'http', status: 409, detail: 'expired', message: 'API 409: expired' }),
    );
    renderAutomation(<ApprovalQueue />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve plan.apply_day for run 3' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approval refused: expired')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Approval refused: expired');
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("Couldn't approve the request: expired", 'error', expect.anything()),
    );
  });

  it('turns the route 409 detail object into a readable refusal naming the server reason', async () => {
    automationApi.approvals.approve.mockRejectedValue(
      new ApiError({
        kind: 'http',
        status: 409,
        detail: JSON.stringify({ reason: 'not_pending', approval_id: 5, decision: 'denied' }),
        message: 'API 409: refused',
      }),
    );
    renderAutomation(<ApprovalQueue />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve plan.apply_day for run 3' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText('Approval refused: it was already decided, replaced or expired in the meantime (not_pending)'),
    ).toBeInTheDocument();
  });

  it('marks an expired approval and disables its decisions with an honest reason', async () => {
    automationApi.approvals.list.mockResolvedValue([
      approval({ expires_at: Math.floor(Date.now() / 1000) - 60 }),
    ]);
    renderAutomation(<ApprovalQueue />);
    expect(await screen.findByText('Expired')).toBeInTheDocument();
    expect(screen.getByText(/the server will refuse this decision/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve plan.apply_day for run 3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject plan.apply_day for run 3' })).toBeDisabled();
  });

  it('explains that the preview was cleared when inputs is null, keeping the hash', async () => {
    automationApi.approvals.list.mockResolvedValue([approval({ inputs: null })]);
    renderAutomation(<ApprovalQueue />);
    expect(await screen.findByText(/preview was cleared when the run reached a terminal status/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Stored inputs for plan.apply_day in run 3')).toBeNull();
    expect(screen.getByText(HASH)).toBeInTheDocument();
  });

  it('shows a loading skeleton while the queue is pending', async () => {
    const pending = deferred<ApprovalOut[]>();
    automationApi.approvals.list.mockReturnValue(pending.promise);
    renderAutomation(<ApprovalQueue />);
    expect(screen.getByText('Loading pending approvals…')).toBeInTheDocument();
    pending.resolve([approval()]);
    expect(await screen.findByText('plan.apply_day')).toBeInTheDocument();
  });

  it('shows an empty state with a way to the runs when nothing is waiting', async () => {
    automationApi.approvals.list.mockResolvedValue([]);
    renderAutomation(<ApprovalQueue />);
    expect(await screen.findByText('No approvals are waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View runs' })).toHaveAttribute('href', '/automation?tab=runs');
  });

  it('shows an error state with Retry in plain words', async () => {
    automationApi.approvals.list.mockRejectedValueOnce(new Error('API 500: boom'));
    renderAutomation(<ApprovalQueue />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load pending approvals");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.approvals.list.mockResolvedValue([approval()]);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('plan.apply_day')).toBeInTheDocument();
  });

  it('shows the offline state with nothing loaded and keeps loaded data with a note offline', async () => {
    setOnline(false);
    automationApi.approvals.list.mockReturnValue(deferred<ApprovalOut[]>().promise);
    const first = renderAutomation(<ApprovalQueue />);
    expect(await screen.findByTestId('automation-approvals-offline')).toHaveTextContent(/You're offline/);
    first.unmount();
    resetRequestCache();

    setOnline(true);
    automationApi.approvals.list.mockResolvedValue([approval()]);
    renderAutomation(<ApprovalQueue />);
    await screen.findByText('plan.apply_day');
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-approvals-offline')).toHaveTextContent(/Showing the last data loaded/);
    expect(screen.getByRole('button', { name: 'Approve plan.apply_day for run 3' })).toBeDisabled();
  });
});
