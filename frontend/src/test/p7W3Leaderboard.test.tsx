import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Leaderboard } from '../pages/Leaderboard';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    leaderboard: { list: vi.fn() },
    kb: { mastery: vi.fn() },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><Leaderboard /></MemoryRouter>);

describe('Leaderboard page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.leaderboard.list).mockReset();
    vi.mocked(endpoints.kb.mastery).mockResolvedValue(null as never);
  });

  it('p7_leaderboard_failed_load_not_empty', async () => {
    vi.mocked(endpoints.leaderboard.list)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({
        items: [{ rank: 1, user_id: 2, name: 'Ada', username: null, avatar_class: 'Wizard', level: 3, current_streak: 0, total_xp: 120, me: false }],
        me: null,
        total_users: 1,
      } as never);

    renderPage();

    // A failed load must not be presented as "No XP yet".
    expect(await screen.findByText('Could not load the leaderboard')).toBeInTheDocument();
    expect(screen.queryByText('No XP yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Ada')).toBeInTheDocument();
    expect(screen.queryByText('Could not load the leaderboard')).not.toBeInTheDocument();
  });

  it('still shows "No XP yet" when the board genuinely has no entries', async () => {
    vi.mocked(endpoints.leaderboard.list).mockResolvedValue({ items: [], me: null, total_users: 0 } as never);
    renderPage();
    expect(await screen.findByText('No XP yet')).toBeInTheDocument();
  });
});
