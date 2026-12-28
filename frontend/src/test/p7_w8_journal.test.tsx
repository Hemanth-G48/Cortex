import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import { Journal } from '../pages/Journal';
import { endpoints, moodApi } from '../services/api';

vi.mock('../components/layout/Header', () => ({ Header: () => null }));

vi.mock('../services/api', () => ({
  endpoints: {
    journal: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  },
  moodApi: { analytics: vi.fn() },
}));

describe('W8 accessibility: Journal mood chips', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.journal.list).mockResolvedValue([]);
    // Analytics failing keeps the default mood list, which is what the chips show.
    vi.mocked(moodApi.analytics).mockRejectedValue(new Error('offline'));
  });

  it('p7_mood_chip_has_accessible_name', async () => {
    renderInHub(<Journal />, { hub: 'life', tab: 'journal' });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'New entry' })[0]).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: 'New entry' })[0]);

    // Emoji-only chips now have a name and expose their pressed state.
    const sad = screen.getByRole('button', { name: 'sad' });
    expect(sad).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(sad);
    expect(screen.getByRole('button', { name: 'sad' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'happy' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('edit save refetches the entry so a concurrent change to other fields is not reverted', async () => {
    const stale = { id: 4, date: '2026-12-26', content: 'old', mood: 'happy', tags: '', user_id: 1 };
    vi.mocked(endpoints.journal.list)
      .mockResolvedValueOnce([stale] as never)
      .mockResolvedValue([{ ...stale, tags: 'edited-elsewhere' }] as never);
    vi.mocked(endpoints.journal.update).mockResolvedValue({} as never);
    renderInHub(<Journal />, { hub: 'life', tab: 'journal' });

    fireEvent.click(await screen.findByRole('button', { name: /^Edit/ }));
    fireEvent.change(screen.getByDisplayValue('old'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(endpoints.journal.update).toHaveBeenCalledWith(4, expect.objectContaining({ content: 'new', tags: 'edited-elsewhere' })),
    );
  });
});
