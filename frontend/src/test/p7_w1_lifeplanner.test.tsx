import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import { LifePlannerDashboard } from '../pages/LifePlannerDashboard';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    lifePlanner: { summary: vi.fn().mockResolvedValue({ daily_log_today: { time_focused: 0 } }) },
    dailyLogs: {
      stats: vi.fn().mockResolvedValue({ streak: 0 }),
      create: vi.fn().mockResolvedValue({}),
    },
    eisenhower: { matrix: vi.fn().mockResolvedValue({ urgent_important: [], important_not_urgent: [], urgent_not_important: [], not_important: [] }), completeTask: vi.fn() },
    events: { today: vi.fn().mockResolvedValue([]), update: vi.fn() },
    goals: { list: vi.fn().mockResolvedValue([]), complete: vi.fn() },
    kb: { weeklyReview: { overview: vi.fn().mockResolvedValue({ weak_topics: [] }) } },
    lifeAreas: { list: vi.fn().mockResolvedValue([]) },
    reminders: { list: vi.fn().mockResolvedValue([]), update: vi.fn() },
    tasks: { list: vi.fn().mockResolvedValue([]), update: vi.fn() },
  },
}));

describe('FN-06 LifePlannerDashboard daily log', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_life_planner_log_does_not_post_fixed_minutes', async () => {
    // The "Log focus time" action lives in the hub header now, so render inside Page at the planner tab.
    renderInHub(<LifePlannerDashboard />, { hub: 'life', tab: 'planner' });
    fireEvent.click(await screen.findByRole('button', { name: 'Log focus time' }));

    // Nothing is posted on the user's behalf: the form opens with the minutes empty.
    expect(endpoints.dailyLogs.create).not.toHaveBeenCalled();
    const minutes = screen.getByLabelText('Minutes focused today') as HTMLInputElement;
    expect(minutes.value).toBe('');

    fireEvent.change(minutes, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(endpoints.dailyLogs.create).toHaveBeenCalledWith(expect.objectContaining({ time_focused: 30 })),
    );
  });
});
