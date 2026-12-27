import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DayPlanSection } from '../components/today/DayPlanSection';
import { endpoints, type IntelDayPlanProposal } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    intel: {
      planProposal: vi.fn(),
      planPropose: vi.fn(),
      planAccept: vi.fn(),
      planReject: vi.fn(),
    },
  },
}));

const DATE = '2026-12-27';

const proposal = (over: Partial<IntelDayPlanProposal> = {}): IntelDayPlanProposal => ({
  date: DATE,
  status: 'proposed',
  blocks: [
    { activity: 'Revise SQL', time_range: '09:00-09:25', source_type: 'topic', source_id: 7, minutes: 25, reason: 'exam soon', locked: false },
    { activity: 'Gym', time_range: '18:00-19:00', source_type: null, source_id: null, minutes: 60, reason: 'kept as set', locked: true },
  ],
  unscheduled: [{ label: 'Essay', minutes: 90, reason: 'no free slot' }],
  feasibility: { scheduled_minutes: 85, available_minutes: 240, feasible: true, conflicts: [], adjustments: [] },
  diff: { added: [], removed: [], kept_locked: 1 },
  input_fingerprint: 'abc',
  created_at: '2026-12-27T08:00:00',
  is_current: true,
  ...over,
});

describe('Daily planning (P8-03 view)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shows the honest empty state when there is no proposal (200 null), with no error and no retry', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(null as never);
    render(<DayPlanSection date={DATE} />);
    expect(await screen.findByText(/No plan proposed for today yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Propose plan' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(endpoints.intel.planProposal).toHaveBeenCalledTimes(1);
  });

  it('shows an error with retry when the proposal cannot be read', async () => {
    vi.mocked(endpoints.intel.planProposal)
      .mockRejectedValueOnce(new Error('API 500: down'))
      .mockResolvedValueOnce(null as never);
    render(<DayPlanSection date={DATE} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this section');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No plan proposed for today yet/);
  });

  it('Propose shows a preview with the locked block marked and the feasibility', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(null as never);
    vi.mocked(endpoints.intel.planPropose).mockResolvedValue(proposal());
    render(<DayPlanSection date={DATE} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Propose plan' }));
    const preview = await screen.findByTestId('plan-preview');
    expect(preview).toHaveTextContent('Revise SQL');
    expect(preview).toHaveTextContent('85 of 240 available minutes · fits the day');
    expect(preview).toHaveTextContent('Essay (90 min): no free slot');
    // The locked block is marked, and nothing says it was overwritten.
    expect(screen.getAllByTestId('plan-locked')).toHaveLength(1);
    expect(endpoints.intel.planPropose).toHaveBeenCalledWith(DATE);
  });

  it('Accept applies the plan and tells the page to reload', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(proposal());
    vi.mocked(endpoints.intel.planAccept).mockResolvedValue({} as never);
    const onApplied = vi.fn();
    render(<DayPlanSection date={DATE} onApplied={onApplied} />);

    fireEvent.click(await screen.findByTestId('plan-accept'));
    await waitFor(() => expect(endpoints.intel.planAccept).toHaveBeenCalledWith(DATE));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Plan applied to today’s schedule/)).toBeInTheDocument();
  });

  it('a stored plan that is no longer current shows out-of-date and disables Accept', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(proposal({ is_current: false }));
    render(<DayPlanSection date={DATE} />);

    expect(await screen.findByTestId('plan-out-of-date')).toHaveTextContent(/Plan out of date/);
    expect(screen.getByTestId('plan-accept')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Propose again' })).toBeEnabled();
  });

  it('Accept that returns 409 shows out-of-date, applies nothing and does not reload', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(proposal());
    vi.mocked(endpoints.intel.planAccept).mockRejectedValue(new Error('API 409: inputs changed'));
    const onApplied = vi.fn();
    render(<DayPlanSection date={DATE} onApplied={onApplied} />);

    fireEvent.click(await screen.findByTestId('plan-accept'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Plan out of date/);
    expect(screen.getByTestId('plan-accept')).toBeDisabled();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('Reject calls the reject endpoint and says the schedule is unchanged', async () => {
    vi.mocked(endpoints.intel.planProposal).mockResolvedValue(proposal());
    vi.mocked(endpoints.intel.planReject).mockResolvedValue(proposal({ status: 'rejected' }));
    render(<DayPlanSection date={DATE} />);

    fireEvent.click(await screen.findByTestId('plan-reject'));
    await waitFor(() => expect(endpoints.intel.planReject).toHaveBeenCalledWith(DATE));
    // The notice and the empty sentence both say it; either way the preview is gone.
    expect((await screen.findAllByText(/Your current schedule is unchanged/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('plan-preview')).not.toBeInTheDocument();
  });
});
