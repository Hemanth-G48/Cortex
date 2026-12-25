import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Character } from '../pages/Character';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    login: vi.fn().mockResolvedValue({
      user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
    }),
    characters: {
      get: vi.fn().mockResolvedValue({ id: 1, user_id: 1, name: 'Alex', level: 4, current_xp: 320, xp_to_next: 500, total_xp: 1200, avatar_class: 'Wizard', streak: 3, stats: {} }),
      addXp: vi.fn().mockResolvedValue({ id: 1, user_id: 1, name: 'Alex', level: 4, current_xp: 330, xp_to_next: 500, total_xp: 1210, avatar_class: 'Wizard', streak: 3, stats: {} }),
    },
    lifeAreas: { list: vi.fn().mockResolvedValue([]) },
    kb: { mastery: vi.fn().mockResolvedValue(null) },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Character />
    </MemoryRouter>,
  );

describe('FN-05 Character page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_character_no_hardcoded_equipped_badge', async () => {
    renderPage();
    await waitFor(() => expect(endpoints.characters.get).toHaveBeenCalled());
    await screen.findByText(/ADD XP|Add XP/i).catch(() => null);
    expect(screen.queryByText('Quest Initiate')).not.toBeInTheDocument();
    expect(screen.queryByText('EQUIPPED BADGE')).not.toBeInTheDocument();
  });

  it('p7_character_manual_xp_hidden_by_default', async () => {
    renderPage();
    await waitFor(() => expect(endpoints.characters.get).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/Loading character/)).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '+10 XP' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show manual XP' }));
    expect(screen.getByRole('button', { name: '+10 XP' })).toBeInTheDocument();
  });

  it('p7_character_addxp_failure_visible', async () => {
    vi.mocked(endpoints.characters.addXp).mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => expect(screen.queryByText(/Loading character/)).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Show manual XP' }));
    fireEvent.click(screen.getByRole('button', { name: '+10 XP' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/XP was not added/));
  });
});
