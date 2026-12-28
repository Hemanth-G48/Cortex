import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ConfirmProvider } from '../design/ui';
import { renderInHub } from './renderInHub';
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
  renderInHub(
    <ConfirmProvider>
      <HabitTracker />
    </ConfirmProvider>,
    { hub: 'habits' },
  );

describe('FN-14 HabitTracker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_habit_log_failure_shows_error', async () => {
    vi.mocked(endpoints.habits.logToday).mockRejectedValueOnce(new Error('500'));
    renderPage();
    await screen.findByText('Gym');
    fireEvent.click(screen.getAllByRole('button', { name: /Log today/ })[0]);

    // The mutation toast names the failure and offers Retry (third argument).
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringMatching(/Couldn't log the habit/), 'error', expect.anything()));
  });

  it('p7_top_streak_is_max_longest', async () => {
    renderPage();
    await screen.findByText('Gym');
    const tile = screen.getByText('Top streak', { selector: '.ds-stat-label' }).closest('.ds-stat')?.querySelector('.ds-stat-value');
    expect(tile?.textContent).toBe('30d');
  });

  it('p7_habit_delete_requires_confirm', async () => {
    renderPage();
    await screen.findByText('Gym');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Gym' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    // The app's own confirm dialog asks first; declining deletes nothing, confirming deletes.
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(endpoints.habits.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Gym' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.habits.delete).toHaveBeenCalledWith(1));
  });
});
