import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  useToast: () => ({ toast: vi.fn() }),
}));

const goal = {
  id: 5, title: 'Run 5k', description: null, quarter: 'Q1', year: 2026, habit_id: null,
  target_date: null, progress_percentage: 40, is_completed: false,
};

const renderPage = () => render(<MemoryRouter><GoalsSetting /></MemoryRouter>);

describe('GoalsSetting form and delete (PROD-7, PROD-8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.goals.list).mockResolvedValue([goal] as never);
    vi.mocked(endpoints.habits.list).mockResolvedValue([{ id: 2, name: 'Read daily', color_theme: 'blue' }] as never);
    vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue({ derived_goals: [] } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_goal_habit_picker_lists_habits', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '+ New Goal' }));
    expect(await screen.findByRole('option', { name: 'Read daily' })).toBeInTheDocument();
  });

  it('p7_goal_progress_clamped_0_100', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '+ New Goal' }));
    const progress = await screen.findByPlaceholderText('Progress %');
    fireEvent.change(progress, { target: { value: '150' } });
    expect(progress).toHaveValue(100);
    fireEvent.change(progress, { target: { value: '-5' } });
    expect(progress).toHaveValue(0);
  });

  it('p7_goal_year_not_nan', async () => {
    renderPage();
    await screen.findByText('Run 5k');
    fireEvent.click(screen.getByRole('button', { name: '+ New Goal' }));
    const year = screen.getByDisplayValue(String(new Date().getFullYear()));
    fireEvent.change(year, { target: { value: '' } });
    expect(year).toHaveValue(new Date().getFullYear());
  });

  it('p7_destructive_habit_actions_confirm: goal remove asks first and does nothing when declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Run 5k' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Delete this goal?'));
    expect(endpoints.goals.delete).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: goal remove runs when confirmed', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(endpoints.goals.delete).mockResolvedValue({} as never);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Run 5k' }));
    await waitFor(() => expect(endpoints.goals.delete).toHaveBeenCalledWith(5));
  });
});
