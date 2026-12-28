import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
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
  id: 4, name: 'Stretching', description: null, is_archived: true,
  archived_reason: 'Auto-archived from a note', archived_document_id: 9,
};

const renderPage = () => render(<MemoryRouter><ConfirmProvider><ArchiveHabits /></ConfirmProvider></MemoryRouter>);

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
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Stretching' }));
    // The app's own confirm dialog asks first; Cancel deletes nothing.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Delete .Stretching.\?/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(endpoints.habits.delete).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: ArchiveHabits delete runs when confirmed', async () => {
    vi.mocked(endpoints.habits.delete).mockResolvedValue({} as never);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Stretching' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.habits.delete).toHaveBeenCalledWith(4));
  });
});
