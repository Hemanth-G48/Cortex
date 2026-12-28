import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HabitReport } from '../pages/HabitReport';
import { endpoints } from '../services/api';


vi.mock('../services/api', () => ({
  endpoints: {
    habits: {
      list: vi.fn().mockResolvedValue([{ id: 1, name: 'Read daily', current_streak: 4, longest_streak: 9, created_at: null }]),
      stats: vi.fn().mockResolvedValue({ records_this_month: 3, days_missed: 2, is_new_record: false, streak_graph: [] }),
      heatmap: vi.fn().mockResolvedValue({ days: [] }),
    },
  },
}));

const renderAt = () =>
  render(
    <MemoryRouter initialEntries={['/habits/1/report']}>
      <Routes>
        <Route path="/habits/:habitId/report" element={<HabitReport />} />
      </Routes>
    </MemoryRouter>,
  );

const statValue = (label: string) =>
  screen.getByText(label, { selector: '.ds-stat-label' }).closest('.ds-stat')?.querySelector('.ds-stat-value')?.textContent;

describe('FN-12 HabitReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_habit_report_failed_stats_show_unknown', async () => {
    // GET requests retry once, so the failure persists until both attempts are done.
    vi.mocked(endpoints.habits.stats).mockRejectedValue(new Error('500'));
    renderAt();

    expect(await screen.findByText('Records this month', { selector: '.ds-stat-label' })).toBeInTheDocument();
    await waitFor(() => expect(statValue('Records this month')).toBe('Not available'), { timeout: 3000 });
    expect(statValue('Days missed')).toBe('Not available');
  });

  it('p7_habit_report_failed_habit_load_not_loading_forever', async () => {
    vi.mocked(endpoints.habits.list).mockRejectedValue(new Error('500'));
    renderAt();

    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent(/Couldn't load this habit/);
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it('pluralises a one-day streak window and one logged day (FE-FIX-J)', async () => {
    vi.mocked(endpoints.habits.list).mockResolvedValue([{ id: 1, name: 'Read daily', current_streak: 4, longest_streak: 9, created_at: null }] as never);
    vi.mocked(endpoints.habits.stats).mockResolvedValue({
      records_this_month: 1, days_missed: 0, is_new_record: false,
      streak_graph: [{ date: '2026-12-20', streak_length: 1 }],
    } as never);
    vi.mocked(endpoints.habits.heatmap).mockResolvedValue({
      days: [{ date: '2026-12-20', completed: true, count: 1 }],
    } as never);
    renderAt();

    expect(await screen.findByText('Streak length over the last 1 day; it is 1 today.')).toBeInTheDocument();
    expect(screen.getByText('1 logged day in the last 30 · filled squares are days you logged it')).toBeInTheDocument();
    expect(screen.queryByText(/1 days/)).toBeNull();
  });
});
