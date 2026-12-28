import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider } from '../components/shared/Toast';
import { ConfirmProvider } from '../design/ui';
import { HabitTracker } from '../pages/HabitTracker';
import { renderInHub } from './renderInHub';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    habits: {
      list: vi.fn(),
      today: vi.fn(),
      logToday: vi.fn().mockResolvedValue({}),
      create: vi.fn(),
      delete: vi.fn(),
    },
    kb: { today: { overview: vi.fn().mockResolvedValue(null) } },
  },
}));

const habit = (id: number, name: string) => ({
  id, name, description: null, frequency: 'daily', target_count: 1,
  current_streak: 0, longest_streak: 0, user_id: 1, color_theme: '', is_archived: false,
  habit_type: 'good', xp_reward: 30, xp_penalty: 0, image_url: null, days_caught: 0,
  goal: null, heatmap_data: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.habits.list).mockResolvedValue([habit(1, 'Read'), habit(2, 'Review')] as never);
  // /habits/today: Read is already logged today, Review is not.
  vi.mocked(endpoints.habits.today).mockResolvedValue([
    { id: 1, name: 'Read', habit_type: 'good', xp_reward: 30, xp_penalty: 0, image_url: null, current_streak: 0, days_caught: 0, log_today: true, xp_today: 30, status: 'done' },
    { id: 2, name: 'Review', habit_type: 'good', xp_reward: 30, xp_penalty: 0, image_url: null, current_streak: 0, days_caught: 0, log_today: false, xp_today: 0, status: null },
  ] as never);
});

const renderPage = () =>
  renderInHub(
    <ConfirmProvider>
      <ToastProvider>
        <HabitTracker />
      </ToastProvider>
    </ConfirmProvider>,
    { hub: 'habits' },
  );

describe('HabitTracker "Log Today" for habits already logged today', () => {
  it('shows a done state, disabled, for a habit logged today', async () => {
    renderPage();
    const done = await screen.findByRole('button', { name: 'Logged today: Read' });
    expect(done).toBeDisabled();
    // The habit not yet logged still offers the action.
    expect(screen.getByRole('button', { name: 'Log today: Review' })).toBeEnabled();
  });

  it('does not repost a habit already logged today; an unlogged habit still logs', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Logged today: Read' });
    fireEvent.click(screen.getByRole('button', { name: 'Logged today: Read' }));
    expect(endpoints.habits.logToday).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Log today: Review' }));
    await waitFor(() => expect(endpoints.habits.logToday).toHaveBeenCalledTimes(1));
    expect(endpoints.habits.logToday).toHaveBeenCalledWith(2);
  });
});
