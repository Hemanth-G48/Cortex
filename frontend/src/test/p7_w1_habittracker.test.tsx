import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HabitTracker } from '../pages/HabitTracker';
import { endpoints } from '../services/api';

const h = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ toasts: [], toast: h.toast, dismiss: () => {} }),
}));


vi.mock('../services/api', () => ({
  endpoints: {
    habits: {
      list: vi.fn().mockResolvedValue([
        { id: 1, name: 'Gym', type: 'good', current_streak: 10, longest_streak: 10, created_at: null, sort_order: 1 },
        { id: 2, name: 'Reading', type: 'good', current_streak: 0, longest_streak: 30, created_at: null, sort_order: 2 },
      ]),
      today: vi.fn().mockResolvedValue([]),
      logToday: vi.fn().mockResolvedValue({ ok: true }),
      delete: vi.fn().mockResolvedValue({ ok: true }),
      create: vi.fn().mockResolvedValue({}),
    },
    kb: { today: { overview: vi.fn().mockResolvedValue(null) } },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <HabitTracker />
    </MemoryRouter>,
  );

describe('FN-14 HabitTracker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_habit_log_failure_shows_error', async () => {
    vi.mocked(endpoints.habits.logToday).mockRejectedValueOnce(new Error('500'));
    renderPage();
    await screen.findByText('Gym');
    fireEvent.click(screen.getAllByRole('button', { name: /Log Today/ })[0]);

    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringMatching(/Could not log/), 'error'));
  });

  it('p7_top_streak_is_max_longest', async () => {
    renderPage();
    await screen.findByText('Gym');
    const tile = screen.getByText('Top Streak', { selector: '.label' }).nextElementSibling;
    expect(tile?.textContent).toBe('30d');
  });

  it('p7_habit_delete_requires_confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPage();
    await screen.findByText('Gym');
    fireEvent.click(screen.getAllByRole('button', { name: '✕' })[0]);

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(endpoints.habits.delete).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
