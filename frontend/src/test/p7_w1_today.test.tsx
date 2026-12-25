import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Today } from '../pages/Today';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      today: { overview: vi.fn() },
      sessions: { start: vi.fn(), complete: vi.fn(), pomodoro: vi.fn() },
      mastery: vi.fn().mockResolvedValue(null),
    },
    characters: { get: vi.fn().mockResolvedValue({ level: 3, xp: 120 }) },
    leaderboard: { list: vi.fn().mockResolvedValue(null) },
  },
  dayApi: { plan: vi.fn(), review: vi.fn(), reviews: vi.fn().mockResolvedValue([]), updateReview: vi.fn() },
  dailyScheduleApi: { toggle: vi.fn() },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Today />
    </MemoryRouter>,
  );

describe('FN-16 Today load state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_today_load_error_has_retry', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValueOnce(new Error('down'));
    renderPage();

    const alert = await screen.findByText(/down/);
    expect(alert).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(endpoints.kb.today.overview).toHaveBeenCalledTimes(2));
  });

  it('p7_today_no_empty_headings_on_error', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValueOnce(new Error('down'));
    renderPage();

    await screen.findByText(/down/);
    expect(screen.queryByText(/DUE REVIEWS/)).not.toBeInTheDocument();
    expect(screen.queryByText('🌅 Morning review')).not.toBeInTheDocument();
    expect(screen.queryByText('🗓️ Schedule today')).not.toBeInTheDocument();
  });
});
