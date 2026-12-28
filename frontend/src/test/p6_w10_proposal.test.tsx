import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScheduleProposalPanel } from '../components/learning/ScheduleProposalPanel';
import { endpoints, type KbScheduleProposal, type LearningSchedule } from '../services/api';

// P6-INT-5 (P6-21): a regenerated schedule is a proposal. Nothing is applied until the user accepts; reject discards it.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      learningPlans: {
        schedule: { accept: vi.fn(), reject: vi.fn() },
      },
    },
  },
}));

const proposal: KbScheduleProposal = {
  diff: { added: [21], removed: [], moved: [{ task_id: 7, from: '2027-01-02', to: '2027-01-03' }], unchanged: 4 },
  missed: [7],
  days: [
    { date: '2027-01-02', label: 'Sat, Jan 2', tasks: [{ task_id: 7, title: 'Limits video', minutes: 30, done: false }] },
    { date: '2027-01-03', label: 'Sun, Jan 3', tasks: [{ task_id: 21, title: 'Limits practice', minutes: 45, done: false }] },
  ],
  generated_at: '2026-12-25T10:00:00',
  mode: 'daily_hours',
  engine: 'deterministic',
  stats: { days: 2, total_hours: 1.25 },
};

const accepted = { plan_id: 3, goal: 'Calculus', mode: 'daily_hours', generated_at: '2027-01-03', engine: 'deterministic', proposed: null } as unknown as LearningSchedule;

describe('ScheduleProposalPanel (P6-INT-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p6_ui_proposal_requires_accept: nothing is applied until accept; reject discards the proposal', async () => {
    const onSchedule = vi.fn();
    vi.mocked(endpoints.kb.learningPlans.schedule.accept).mockResolvedValue({ schedule: accepted });
    vi.mocked(endpoints.kb.learningPlans.schedule.reject).mockResolvedValue({ schedule: { ...accepted, proposed: null } });

    render(<ScheduleProposalPanel planId={3} proposal={proposal} onSchedule={onSchedule} />);

    // Showing the proposal changes nothing and calls nothing.
    expect(screen.getByText(/Nothing changes until you accept it/)).toBeInTheDocument();
    expect(screen.getByText('1 added · 1 moved · 0 removed · 4 unchanged')).toBeInTheDocument();
    expect(screen.getByText(/1 missed task will be placed again/)).toBeInTheDocument();
    expect(endpoints.kb.learningPlans.schedule.accept).not.toHaveBeenCalled();
    expect(endpoints.kb.learningPlans.schedule.reject).not.toHaveBeenCalled();
    expect(onSchedule).not.toHaveBeenCalled();

    // Reject: discards the proposal only. Accept is not called.
    fireEvent.click(screen.getByRole('button', { name: 'Reject proposal' }));
    await waitFor(() => expect(onSchedule).toHaveBeenCalledTimes(1));
    expect(endpoints.kb.learningPlans.schedule.reject).toHaveBeenCalledWith(3);
    expect(endpoints.kb.learningPlans.schedule.accept).not.toHaveBeenCalled();
    expect(onSchedule.mock.calls[0][0]).toMatchObject({ proposed: null });
  });

  it('lists the days and tasks it would create, marking new and moved ones, before the user accepts', () => {
    render(<ScheduleProposalPanel planId={3} proposal={proposal} onSchedule={vi.fn()} />);
    const days = screen.getByRole('list', { name: 'Proposed days' });
    expect(days).toHaveTextContent('Sat, Jan 2: 1 task');
    expect(days).toHaveTextContent('Limits video (moved)');
    expect(days).toHaveTextContent('Sun, Jan 3: 1 task');
    expect(days).toHaveTextContent('Limits practice (new)');
    expect(endpoints.kb.learningPlans.schedule.accept).not.toHaveBeenCalled();
  });

  it('accept applies the proposal through the accept endpoint only', async () => {
    const onSchedule = vi.fn();
    vi.mocked(endpoints.kb.learningPlans.schedule.accept).mockResolvedValue({ schedule: accepted });

    render(<ScheduleProposalPanel planId={3} proposal={proposal} onSchedule={onSchedule} />);
    fireEvent.click(screen.getByRole('button', { name: 'Accept proposal' }));

    await waitFor(() => expect(onSchedule).toHaveBeenCalledWith(accepted));
    expect(endpoints.kb.learningPlans.schedule.accept).toHaveBeenCalledWith(3);
    expect(endpoints.kb.learningPlans.schedule.reject).not.toHaveBeenCalled();
  });

  it('a failed accept changes nothing and says so', async () => {
    const onSchedule = vi.fn();
    vi.mocked(endpoints.kb.learningPlans.schedule.accept).mockRejectedValue(new Error('409 There is no proposed schedule to accept'));

    render(<ScheduleProposalPanel planId={3} proposal={proposal} onSchedule={onSchedule} />);
    fireEvent.click(screen.getByRole('button', { name: 'Accept proposal' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('There is no proposed schedule to accept');
    expect(onSchedule).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Accept proposal' })).toBeEnabled();
  });
});
