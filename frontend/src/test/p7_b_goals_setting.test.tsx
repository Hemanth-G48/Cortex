import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { ConfirmProvider } from '../design/ui';
import { GoalsSetting } from '../pages/GoalsSetting';
import { endpoints } from '../services/api';
import { renderInHub } from './renderInHub';

vi.mock('../services/api', () => ({
  endpoints: {
    goals: { list: vi.fn(), create: vi.fn(), update: vi.fn(), complete: vi.fn(), delete: vi.fn() },
    habits: { list: vi.fn() },
    kb: { weeklyReview: { overview: vi.fn() } },
  },
}));

const goal = {
  id: 5, title: 'Run 5k', description: null, quarter: 'Q1', year: 2026, habit_id: null,
  target_date: null, progress_percentage: 40, is_completed: false,
};

const renderPage = () => renderInHub(<ConfirmProvider><GoalsSetting /></ConfirmProvider>, { hub: 'goals', tab: 'plan' });
const openNew = async () => fireEvent.click(await screen.findByRole('button', { name: 'New goal' }));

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
    await openNew();
    expect(await screen.findByRole('option', { name: 'Read daily' })).toBeInTheDocument();
  });

  it('p7_goal_progress_clamped_0_100: out-of-range progress is refused and nothing is sent', async () => {
    renderPage();
    await openNew();
    fireEvent.change(await screen.findByLabelText('Goal title'), { target: { value: 'Ship' } });
    const progress = screen.getByLabelText('Progress (%)');
    for (const bad of ['150', '-5']) {
      fireEvent.change(progress, { target: { value: bad } });
      fireEvent.click(screen.getByRole('button', { name: 'Create goal' }));
      expect(await screen.findByText('Progress must be between 0 and 100.')).toBeInTheDocument();
    }
    expect(endpoints.goals.create).not.toHaveBeenCalled();
  });

  it('p7_goal_year_not_nan: a cleared year is refused, never sent as 0 or NaN', async () => {
    renderPage();
    await screen.findByText('Run 5k');
    await openNew();
    fireEvent.change(await screen.findByLabelText('Goal title'), { target: { value: 'Ship' } });
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create goal' }));
    expect(await screen.findByText('Enter a year between 2000 and 2100.')).toBeInTheDocument();
    expect(endpoints.goals.create).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: goal remove asks first and does nothing when declined', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete goal Run 5k' }));
    expect(await screen.findByRole('dialog', { name: /Delete .Run 5k.\?/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(endpoints.goals.delete).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: goal remove runs when confirmed', async () => {
    vi.mocked(endpoints.goals.delete).mockResolvedValue({} as never);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete goal Run 5k' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.goals.delete).toHaveBeenCalledWith(5));
  });
});
