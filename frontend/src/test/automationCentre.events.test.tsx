import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DeadLetters } from '../components/automation/DeadLetters';
import { EventRules } from '../components/automation/EventRules';
import { EventsTab } from '../components/automation/EventsTab';
import { ApiError } from '../data/errors';
import { resetRequestCache } from '../data/testing';
import type { EventOut, RuleOut } from '../services/api';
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
  scope: 'event:deadline_approaching',
  enabled: true,
  max_level: 1,
  limits: { max_per_day: 3 },
  updated_at: '2026-12-28T01:00:00',
  ...over,
});

const event = (over: Partial<EventOut> = {}): EventOut => ({
  id: 9,
  user_id: 1,
  event_type: 'deadline_approaching',
  source_type: 'assignment',
  source_id: 12,
  dedupe_key: 'deadline:assignment:12:2026-12-31',
  payload: {},
  status: 'dead',
  attempts: 3,
  next_attempt_at: null,
  last_error: 'planner crashed',
  created_at: '2026-12-28T02:00:00',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  automationApi.rules.list.mockResolvedValue([rule(), rule({ scope: 'workflow:daily_startup', max_level: 2, limits: {} })]);
  automationApi.events.list.mockResolvedValue([event()]);
  automationApi.events.retry.mockResolvedValue(event({ status: 'new' }));
});

afterEach(() => setOnline(true));

describe('EventRules (Automation Centre events tab)', () => {
  it('reads rules and events once each, shows event rules only, and picks the latest dispatch per event type', async () => {
    automationApi.events.list.mockResolvedValue([
      event({ id: 7, status: 'done', created_at: '2026-12-28T01:00:00' }),
      event({ id: 9, status: 'failed', created_at: '2026-12-28T02:00:00' }),
    ]);
    renderAutomation(<EventRules />);
    expect(await screen.findByText('Deadline approaching')).toBeInTheDocument();
    expect(automationApi.rules.list).toHaveBeenCalledTimes(1);
    expect(automationApi.events.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('daily_startup')).toBeNull();
    const row = screen.getByText('Deadline approaching').closest('tr') as HTMLElement;
    expect(within(row).getByText('Enabled')).toBeInTheDocument();
    expect(within(row).getByText('L1')).toBeInTheDocument();
    expect(within(row).getByText('max per day 3')).toBeInTheDocument();
    expect(within(row).getByText('Failed')).toBeInTheDocument();
    expect(within(row).queryByText('Done')).toBeNull();
  });

  it('says "No dispatches yet" when the event type has no history rows', async () => {
    automationApi.events.list.mockResolvedValue([]);
    renderAutomation(<EventRules />);
    expect(await screen.findByText('No dispatches yet')).toBeInTheDocument();
  });

  it('shows a loading skeleton, empty state with reload, error with Retry, and the offline state', async () => {
    const pending = deferred<RuleOut[]>();
    automationApi.rules.list.mockReturnValue(pending.promise);
    const loading = renderAutomation(<EventRules />);
    expect(screen.getByText('Loading event rules…')).toBeInTheDocument();
    loading.unmount();
    resetRequestCache();

    automationApi.rules.list.mockResolvedValue([rule({ scope: 'workflow:daily_startup' })]);
    const empty = renderAutomation(<EventRules />);
    expect(await screen.findByText('No event rules are set')).toBeInTheDocument();
    const before = automationApi.rules.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Reload event rules' }));
    await waitFor(() => expect(automationApi.rules.list.mock.calls.length).toBeGreaterThan(before));
    empty.unmount();
    resetRequestCache();

    automationApi.rules.list.mockRejectedValueOnce(new Error('API 500: boom'));
    const errored = renderAutomation(<EventRules />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load event rules");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.rules.list.mockResolvedValue([rule()]);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Deadline approaching')).toBeInTheDocument();
    errored.unmount();
    resetRequestCache();

    setOnline(false);
    automationApi.rules.list.mockReturnValue(deferred<RuleOut[]>().promise);
    renderAutomation(<EventRules />);
    expect(await screen.findByTestId('automation-event-rules-offline')).toHaveTextContent(/You're offline/);
  });

  it('keeps loaded event rules visible offline with a note', async () => {
    renderAutomation(<EventRules />);
    await screen.findByText('Deadline approaching');
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-event-rules-offline')).toHaveTextContent(/Showing the last data loaded/);
  });
});

describe('DeadLetters (Automation Centre events tab)', () => {
  it('requests events with status=dead once and lists event, dedupe key, attempts, error and created time', async () => {
    renderAutomation(<DeadLetters />);
    expect(await screen.findByText('Deadline approaching')).toBeInTheDocument();
    expect(automationApi.events.list).toHaveBeenCalledWith('dead');
    expect(screen.getByText('deadline:assignment:12:2026-12-31')).toBeInTheDocument();
    expect(screen.getByText('planner crashed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry event 9' })).toBeInTheDocument();
  });

  it('Retry asks first: Cancel sends nothing; confirming calls POST /events/{id}/retry and toasts the returned status', async () => {
    renderAutomation(<DeadLetters />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry event 9' }));
    let promptText = await screen.findByText('Retry deadline_approaching event #9?');
    let prompt = promptText.closest('[role="dialog"]') as HTMLElement;
    expect(within(prompt).getByText(/dedupe key keeps a replayed event/)).toBeInTheDocument();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Retry deadline_approaching event #9?')).not.toBeInTheDocument());
    expect(automationApi.events.retry).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry event 9' }));
    promptText = await screen.findByText('Retry deadline_approaching event #9?');
    prompt = promptText.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(prompt).getByRole('button', { name: 'Retry event' }));
    await waitFor(() => expect(automationApi.events.retry).toHaveBeenCalledWith(9));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Retried deadline_approaching event #9 — New', 'success', undefined));
  });

  it('a failed retry toasts the server message', async () => {
    automationApi.events.retry.mockRejectedValue(
      new ApiError({ kind: 'http', status: 500, message: 'API 500: still failing' }),
    );
    renderAutomation(<DeadLetters />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry event 9' }));
    const prompt = (await screen.findByText('Retry deadline_approaching event #9?')).closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(prompt).getByRole('button', { name: 'Retry event' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Couldn't retry the event: The server hit an error. Try again in a moment.",
        'error',
        expect.anything(),
      ),
    );
  });

  it('shows loading, empty with reload, error with Retry, and offline states; disables retry offline', async () => {
    const pending = deferred<EventOut[]>();
    automationApi.events.list.mockReturnValue(pending.promise);
    const loading = renderAutomation(<DeadLetters />);
    expect(screen.getByText('Loading dead-letter events…')).toBeInTheDocument();
    loading.unmount();
    resetRequestCache();

    automationApi.events.list.mockResolvedValue([]);
    const empty = renderAutomation(<DeadLetters />);
    expect(await screen.findByText('No dead-letter events')).toBeInTheDocument();
    const before = automationApi.events.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Reload dead letters' }));
    await waitFor(() => expect(automationApi.events.list.mock.calls.length).toBeGreaterThan(before));
    empty.unmount();
    resetRequestCache();

    automationApi.events.list.mockRejectedValueOnce(new Error('API 500: boom'));
    const errored = renderAutomation(<DeadLetters />);
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent("Couldn't load dead-letter events");
    expect(alert).not.toHaveTextContent(/API 500/);
    automationApi.events.list.mockResolvedValue([event()]);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Deadline approaching')).toBeInTheDocument();
    errored.unmount();
    resetRequestCache();

    setOnline(false);
    automationApi.events.list.mockReturnValue(deferred<EventOut[]>().promise);
    const offline = renderAutomation(<DeadLetters />);
    expect(await screen.findByTestId('automation-dead-letters-offline')).toHaveTextContent(/You're offline/);
    offline.unmount();
    resetRequestCache();

    setOnline(true);
    automationApi.events.list.mockResolvedValue([event()]);
    renderAutomation(<DeadLetters />);
    await screen.findByText('Deadline approaching');
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByTestId('automation-dead-letters-offline')).toHaveTextContent(/Showing the last data loaded/);
    expect(screen.getByRole('button', { name: 'Retry event 9' })).toBeDisabled();
  });
});

describe('EventsTab', () => {
  it('renders the event rules panel and the dead-letter panel together', async () => {
    renderAutomation(<EventsTab />);
    expect(await screen.findByRole('region', { name: 'Event rules' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Dead-letter events' })).toBeInTheDocument();
    expect(await screen.findByText('planner crashed')).toBeInTheDocument();
    // Rules panel reads GET /events without a status; dead letters ask for status=dead.
    expect(automationApi.events.list).toHaveBeenCalledWith();
    expect(automationApi.events.list).toHaveBeenCalledWith('dead');
  });
});
