import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Leaderboard } from '../pages/Leaderboard';
import { renderInHub } from './renderInHub';

vi.mock('../services/api', () => ({
  endpoints: {
    leaderboard: { list: vi.fn().mockResolvedValue({ items: [], me: null, total_users: 0 }) },
    kb: { mastery: vi.fn().mockResolvedValue(null) },
  },
}));

// RpgLayout (page-level header + aside shell) was removed: the hub Page now provides the title and
// the content sits in the main column. These are the F-02 / F-20 invariants, ported to the hub render.
describe('Quest Centre tab layout (F-02, F-20)', () => {
  it('renders page content with no page-level aside and no fixed sidebar', async () => {
    const { container } = renderInHub(<Leaderboard />, { hub: 'quest-centre', tab: 'leaderboard' });
    await screen.findByText('No XP yet');
    // A page-level aside was fixed over the global nav at 240px; the global Sidebar already links these routes.
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('.rpg-sidebar')).toBeNull();
    expect(container.querySelector('.qc-page')).not.toBeNull();
  });

  it('has no leftover 73px offset under the in-flow header (F-02)', async () => {
    const { container } = renderInHub(<Leaderboard />, { hub: 'quest-centre', tab: 'leaderboard' });
    await screen.findByText('No XP yet');
    expect(container.innerHTML).not.toContain('margin-top: 73px');
  });
});
