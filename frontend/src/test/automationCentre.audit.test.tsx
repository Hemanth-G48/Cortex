import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AuditHistory } from '../components/automation/AuditHistory';
import { resetRequestCache } from '../data/testing';
import type { AuditOut } from '../services/api';
import { automationApi, deferred, renderAutomation, setOnline } from './automationCentreHarness';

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

const FULL_HASH = 'c'.repeat(64);

const audit = (over: Partial<AuditOut> = {}): AuditOut => ({
  id: 1,
  user_id: 1,
  seq: 1,
  prev_hash: '0'.repeat(64),
  hash: FULL_HASH,
  run_id: 3,
  step_id: 11,
  tool: 'plan.apply_day',
  level: 2,
  actor: 'planner',
  decision: 'allowed',
  outcome: 'ok',
  inputs_hash: 'a'.repeat(64),
  refs: {},
  created_at: '2026-12-28T03:00:00',
  ...over,
});

const manyRows = (count: number): AuditOut[] =>
  Array.from({ length: count }, (_, i) => audit({ id: i + 1, seq: i + 1 }));

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  automationApi.audit.list.mockResolvedValue(manyRows(25));
});

afterEach(() => setOnline(true));

describe('AuditHistory (Automation Centre audit tab)', () => {
  it('loads the audit with the fetch limit once and shows tool, decision, outcome, level, run/step and hash', async () => {
    renderAutomation(<AuditHistory />);
    expect(await screen.findByText('Showing 1–20 of 25')).toBeInTheDocument();
    expect(automationApi.audit.list).toHaveBeenCalledTimes(1);
    expect(automationApi.audit.list).toHaveBeenCalledWith(null, 200);
    const region = screen.getByRole('region', { name: 'Action audit' });
    expect(within(region).getAllByRole('row')).toHaveLength(21); // header + 20 rows on page 1
    expect(within(region).getAllByText('plan.apply_day').length).toBeGreaterThan(0);
    expect(within(region).getAllByText('Allowed').length).toBeGreaterThan(0);
    expect(within(region).getAllByText('Outcome: Ok').length).toBeGreaterThan(0);
    expect(within(region).getAllByText('Level L2').length).toBeGreaterThan(0);
    expect(within(region).getAllByText('#3').length).toBeGreaterThan(0);
    expect(within(region).getAllByText('step #11').length).toBeGreaterThan(0);
    expect(within(region).getAllByTitle('a'.repeat(64)).length).toBeGreaterThan(0);
  });

  it('paginates the fetched rows 20 at a time with the design Pagination primitive', async () => {
    renderAutomation(<AuditHistory />);
    await screen.findByText('Showing 1–20 of 25');
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('Showing 21–25 of 25')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Action audit' });
    expect(within(region).getAllByRole('row')).toHaveLength(6); // header + 5 rows
    expect(within(region).getAllByText('21').length).toBeGreaterThan(0); // first seq on page 2
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Showing 1–20 of 25')).toBeInTheDocument();
  });

  it('filters by run id through GET audit?run_id=&limit= and clears the filter', async () => {
    renderAutomation(<AuditHistory />);
    await screen.findByText('Showing 1–20 of 25');
    fireEvent.change(screen.getByLabelText('Filter by run'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    await waitFor(() => expect(automationApi.audit.list).toHaveBeenCalledWith(3, 200));
    expect(await screen.findByRole('button', { name: 'Clear filter' })).toBeInTheDocument();
    const before = automationApi.audit.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    await waitFor(() => expect(automationApi.audit.list.mock.calls.length).toBeGreaterThan(before));
    expect(automationApi.audit.list.mock.calls.at(-1)?.slice(0, 2)).toEqual([null, 200]);
    expect((screen.getByLabelText('Filter by run') as HTMLInputElement).value).toBe('');
  });

  it('rejects an invalid run id without calling the endpoint', async () => {
    renderAutomation(<AuditHistory />);
    await screen.findByText('Showing 1–20 of 25');
    const before = automationApi.audit.list.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Filter by run'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    expect(await screen.findByText('Enter a whole run number greater than 0 (for example 3).')).toBeInTheDocument();
    expect(automationApi.audit.list.mock.calls.length).toBe(before);
  });

  it('shows an empty state with a way forward when there are no audit rows', async () => {
    automationApi.audit.list.mockResolvedValue([]);
    renderAutomation(<AuditHistory />);
    expect(await screen.findByText('No audit rows yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open workflows' })).toHaveAttribute('href', '/automation?tab=workflows');
  });

  it('shows a filtered empty state that names the run and clears the filter', async () => {
    automationApi.audit.list.mockImplementation(async (runId?: number | null) => (runId === 9 ? [] : [audit()]));
    renderAutomation(<AuditHistory />);
    await screen.findByText('Showing 1–1 of 1');
    fireEvent.change(screen.getByLabelText('Filter by run'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    expect(await screen.findByText('No audit rows for run #9')).toBeInTheDocument();
    expect(automationApi.audit.list).toHaveBeenCalledWith(9, 200);
    fireEvent.click(screen.getByRole('button', { name: 'Show all rows' }));
    await waitFor(() => expect(automationApi.audit.list.mock.calls.at(-1)?.slice(0, 2)).toEqual([null, 200]));
    expect(await screen.findByText('Showing 1–1 of 1')).toBeInTheDocument();
  });

  it('shows the loading skeleton, error with Retry, and the offline state with nothing loaded', async () => {
    const pending = deferred<AuditOut[]>();
    automationApi.audit.list.mockReturnValue(pending.promise);
    const loading = renderAutomation(<AuditHistory />);
    expect(screen.getByText('Loading the audit history…')).toBeInTheDocument();
    loading.unmount();
    resetRequestCache();

    automationApi.audit.list.mockRejectedValueOnce(new Error('API 500: boom'));
    const errored = renderAutomation(<AuditHistory />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load the audit history");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.audit.list.mockResolvedValue(manyRows(2));
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Showing 1–2 of 2')).toBeInTheDocument();
    errored.unmount();
    resetRequestCache();

    setOnline(false);
    automationApi.audit.list.mockReturnValue(deferred<AuditOut[]>().promise);
    renderAutomation(<AuditHistory />);
    expect(await screen.findByTestId('automation-audit-offline')).toHaveTextContent(/You're offline/);
  });

  it('keeps loaded audit rows visible offline with an offline note', async () => {
    renderAutomation(<AuditHistory />);
    await screen.findByText('Showing 1–20 of 25');
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-audit-offline')).toHaveTextContent(/Showing the last data loaded/);
    expect(screen.getAllByText('plan.apply_day').length).toBeGreaterThan(0);
  });
});
