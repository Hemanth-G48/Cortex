import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LifePlannerDashboard } from '../pages/LifePlannerDashboard';
import { endpoints } from '../services/api';

vi.mock('../components/lifeplanner/DailyLogWidget', () => ({
  DailyLogWidget: ({ onLogIn }: { onLogIn: () => void }) => <button onClick={onLogIn}>Log In Today</button>,
}));
vi.mock('../components/lifeplanner/MiniCalendar', () => ({ MiniCalendar: () => null }));
vi.mock('../components/lifeplanner/LifeNavigationGrid', () => ({ LifeNavigationGrid: () => null }));
vi.mock('../components/lifeplanner/RadarChartWidget', () => ({ RadarChartWidget: () => null }));
vi.mock('../components/lifeplanner/QuickTaskManager', () => ({ QuickTaskManager: () => null }));
vi.mock('../components/lifeplanner/LifeAreasGoals', () => ({ LifeAreasGoals: () => null }));
vi.mock('../components/lifeplanner/EisenhowerMatrixWidget', () => ({ EisenhowerMatrixWidget: () => null }));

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
    render(
      <MemoryRouter>
        <LifePlannerDashboard />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Log In Today' }));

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
