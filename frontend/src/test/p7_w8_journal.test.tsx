import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    render(<Journal />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /New Entry/ })[0]).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: /New Entry/ })[0]);

    // Emoji-only chips now have a name and expose their pressed state.
    const sad = screen.getByRole('button', { name: 'sad' });
    expect(sad).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(sad);
    expect(screen.getByRole('button', { name: 'sad' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'happy' })).toHaveAttribute('aria-pressed', 'false');
  });
});
