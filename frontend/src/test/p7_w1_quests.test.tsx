import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Quests } from '../pages/Quests';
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

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/quests" element={<Quests />} />
      </Routes>
    </MemoryRouter>,
  );

describe('FN-24 Quests input and stat scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.quests.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.questCentre.board).mockResolvedValue(board);
  });

  it('p7_quest_blank_xp_rejected', async () => {
    renderAt('/quests');
    fireEvent.click(await screen.findByRole('button', { name: '+ New Quest' }));

    fireEvent.change(screen.getByPlaceholderText('Quest title'), { target: { value: 'Run 5k' } });
    fireEvent.change(screen.getByPlaceholderText('XP reward'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('XP must be a whole number above 0.');
    // A blank field must not silently become the 50 XP default.
    expect(endpoints.quests.create).not.toHaveBeenCalled();
  });

  it('p7_quest_stat_tiles_label_scope', async () => {
    const { unmount } = renderAt('/quests');
    expect(await screen.findByText('Active Quests · all categories')).toBeInTheDocument();
    expect(screen.getByText('Total XP Earned · all categories')).toBeInTheDocument();
    unmount();

    // Without the account-wide board, the tiles count only the filtered list.
    vi.mocked(endpoints.questCentre.board).mockRejectedValue(new Error('down'));
    renderAt('/quests?category=Work');
    expect(await screen.findByText('Active Quests · Work')).toBeInTheDocument();
  });
});
