import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { Quests } from '../pages/Quests';
import { renderInHub } from './renderInHub';
import { resetRequestCache } from '../data/testing';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    quests: { list: vi.fn(), create: vi.fn(), delete: vi.fn(), complete: vi.fn() },
    questCentre: { board: vi.fn() },
  },
}));

const board = {
  quests: { open: 4, completed: 2 },
  characters: { total_xp: 320 },
} as never;

// Quests is header-less now: "New quest" is the hub header action, so render it the way the hub does.
const renderAt = (query = '') => renderInHub(<Quests />, { hub: 'quest-centre', tab: 'quests', query });

describe('FN-24 Quests input and stat scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRequestCache(); // requests are cached by key across renders
    vi.mocked(endpoints.quests.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.questCentre.board).mockResolvedValue(board);
  });

  it('p7_quest_blank_xp_rejected', async () => {
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'New quest' }));

    fireEvent.change(screen.getByLabelText('Quest title'), { target: { value: 'Run 5k' } });
    fireEvent.change(screen.getByLabelText('XP reward'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create quest' }));

    // Field errors are announced by the design system's status region (role=status), not role=alert.
    expect(await screen.findByText('XP must be a whole number above 0.')).toBeInTheDocument();
    // A blank field must not silently become the 50 XP default.
    expect(endpoints.quests.create).not.toHaveBeenCalled();
  });

  it('p7_quest_stat_tiles_label_scope', async () => {
    const { unmount } = renderAt();
    expect(await screen.findByText('Active Quests · all categories')).toBeInTheDocument();
    expect(screen.getByText('Total XP Earned · all categories')).toBeInTheDocument();
    unmount();
    resetRequestCache();

    // Without the account-wide board, the tiles count only the filtered list.
    vi.mocked(endpoints.questCentre.board).mockRejectedValue(new Error('down'));
    renderAt('category=Work');
    expect(await screen.findByText('Active Quests · Work')).toBeInTheDocument();
  });
});
