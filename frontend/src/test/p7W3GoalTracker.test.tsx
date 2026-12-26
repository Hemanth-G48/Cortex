import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GoalTracker } from '../components/widgets/GoalTracker';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    goals: { list: vi.fn() },
  },
}));

const currentQuarter = `Q${Math.floor(new Date().getMonth() / 3) + 1}`;

describe('GoalTracker widget load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.goals.list).mockReset();
  });

  it('p7_goal_tracker_failed_load_visible', async () => {
    vi.mocked(endpoints.goals.list)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([
        { id: 1, title: 'Finish CTF course', quarter: currentQuarter, progress_percentage: 40 },
      ] as never);

    render(<GoalTracker />);

    // A failed load is shown as unavailable, not as "no goals this quarter".
    expect(await screen.findByText('Goals could not be loaded.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Finish CTF course')).toBeInTheDocument();
  });
});
