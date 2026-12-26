import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HabitLogs } from '../pages/HabitLogs';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    habits: {
      list: vi.fn(),
      logs: vi.fn(),
      stats: vi.fn(),
      reorder: vi.fn(),
      updateLog: vi.fn(),
      deleteLog: vi.fn(),
    },
  },
}));

const habit = { id: 7, name: 'Read', user_id: 1 } as never;
const logs = [
  { id: 1, habit_id: 7, date: '2026-12-25', count: 1, completed: true, sort_order: 0 },
  { id: 2, habit_id: 7, date: '2026-12-25', count: 2, completed: true, sort_order: 1 },
] as never;

describe('W8 accessibility: HabitLogs reorder without drag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.habits.list).mockResolvedValue([habit]);
    vi.mocked(endpoints.habits.logs).mockResolvedValue(logs);
    vi.mocked(endpoints.habits.stats).mockResolvedValue(null as never);
    vi.mocked(endpoints.habits.reorder).mockResolvedValue({} as never);
  });

  it('p7_habit_logs_reorder_by_keyboard', async () => {
    render(
      <MemoryRouter>
        <HabitLogs />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Move down/ })[0]).toBeInTheDocument());

    // Move the first row down: the same-day order becomes [2, 1].
    fireEvent.click(screen.getAllByRole('button', { name: /Move down/ })[0]);
    await waitFor(() => expect(endpoints.habits.reorder).toHaveBeenCalledWith([2, 1]));
  });
});
