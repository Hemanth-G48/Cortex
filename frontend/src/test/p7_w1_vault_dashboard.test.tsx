import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VaultDashboard } from '../pages/VaultDashboard';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => {
  const empty = () => Promise.resolve([]);
  return {
    endpoints: {
      login: vi.fn().mockResolvedValue({
        user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
      }),
      vault: {
        summary: vi.fn().mockResolvedValue({ overdue_tasks: 0, overdue_last_week: 0, current_week_streaks: [{ habit: 'Read daily', streak: 3 }] }),
        calendar: vi.fn().mockResolvedValue({ days: [] }),
        tasks: vi.fn().mockImplementation(empty),
      },
      habits: {
        list: vi.fn().mockImplementation(empty),
        heatmap: vi.fn().mockImplementation(empty),
        heatmaps: vi.fn().mockImplementation(empty),
        logs: vi.fn().mockImplementation(empty),
        stats: vi.fn().mockRejectedValue(new Error('no stats')),
        logToday: vi.fn(),
        deleteLog: vi.fn(),
      },
      projects: {
        list: vi.fn().mockImplementation(empty),
        summaries: vi.fn().mockResolvedValue({}),
      },
      tasks: { list: vi.fn().mockImplementation(empty), update: vi.fn() },
    },
  };
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <VaultDashboard />
    </MemoryRouter>,
  );

describe('FN-13 VaultDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_vault_habit_stats_have_no_placeholder_zero', async () => {
    renderPage();
    await screen.findByText(/Read daily/);
    expect(screen.queryByText(/Days missed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 days missed/)).not.toBeInTheDocument();
  });

  it('p7_vault_error_is_inline_with_retry', async () => {
    // A failed GET is retried once by the data layer, so the source keeps failing until Retry.
    vi.mocked(endpoints.vault.summary).mockRejectedValue(new Error('down'));
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Couldn't load some board data/);
    // The rest of the page is still there, not replaced by the error line.
    expect(screen.getByText('Project Manager')).toBeInTheDocument();

    vi.mocked(endpoints.vault.summary).mockResolvedValue({ overdue_tasks: 0, overdue_last_week: 0, current_week_streaks: [] } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
