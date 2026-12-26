import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GoalsSetting } from '../pages/GoalsSetting';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    goals: { list: vi.fn(), create: vi.fn(), update: vi.fn(), complete: vi.fn(), delete: vi.fn() },
    habits: { list: vi.fn() },
    kb: { weeklyReview: { overview: vi.fn() } },
  },
}));

vi.mock('../hooks/useToast', () => ({
  useToast: () => vi.fn(),
}));

const renderPage = () => render(<MemoryRouter><GoalsSetting /></MemoryRouter>);

describe('GoalsSetting page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.goals.list).mockReset();
    vi.mocked(endpoints.habits.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue({ derived_goals: [] } as never);
  });

  it('p7_goals_setting_failed_load_single_message', async () => {
    vi.mocked(endpoints.goals.list).mockRejectedValue(new Error('down'));
    renderPage();

    // One message only: the failure, not a second "No goals yet" beneath it.
    expect(await screen.findByText('Failed to load goals')).toBeInTheDocument();
    expect(screen.queryByText(/No goals yet/)).not.toBeInTheDocument();
  });
});
