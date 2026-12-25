import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ArchiveHabits } from '../pages/ArchiveHabits';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    habits: { list: vi.fn(), unarchive: vi.fn(), delete: vi.fn() },
    kb: { stats: vi.fn() },
  },
}));

vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

const habit = {
  id: 4, name: 'Stretching', description: null,
  archived_reason: 'Auto-archived from a note', archived_document_id: 9,
};

const renderPage = () => render(<MemoryRouter><ArchiveHabits /></MemoryRouter>);

describe('ArchiveHabits link and delete (F1, PROD-8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.habits.list).mockResolvedValue([habit] as never);
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_archive_habits_link_targets_existing_route', async () => {
    renderPage();
    const link = await screen.findByRole('link', { name: 'view source note' });
    expect(link).toHaveAttribute('href', '/knowledge-base');
  });

  it('p7_destructive_habit_actions_confirm: ArchiveHabits delete asks first and does nothing when declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Delete this habit?'));
    expect(endpoints.habits.delete).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: ArchiveHabits delete runs when confirmed', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(endpoints.habits.delete).mockResolvedValue({} as never);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.habits.delete).toHaveBeenCalledWith(4));
  });
});
