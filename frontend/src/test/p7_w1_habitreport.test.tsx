import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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

const statValue = (label: string) => screen.getByText(label, { selector: '.label' }).nextElementSibling?.textContent;

describe('FN-12 HabitReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_habit_report_failed_stats_show_unknown', async () => {
    vi.mocked(endpoints.habits.stats).mockRejectedValueOnce(new Error('500'));
    renderAt();

    expect(await screen.findByText('Records this month', { selector: '.label' })).toBeInTheDocument();
    expect(statValue('Records this month')).toBe('Not available');
    expect(statValue('Days missed')).toBe('Not available');
  });

  it('p7_habit_report_failed_habit_load_not_loading_forever', async () => {
    vi.mocked(endpoints.habits.list).mockRejectedValueOnce(new Error('500'));
    renderAt();

    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load this habit/);
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });
});
