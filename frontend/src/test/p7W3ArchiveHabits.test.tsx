import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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

const renderPage = () => render(<MemoryRouter><ArchiveHabits /></MemoryRouter>);

describe('ArchiveHabits page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.habits.list).mockReset();
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
  });

  it('p7_archive_habits_failed_load_visible', async () => {
    // GET requests retry once on their own, so the failure has to persist until the user presses Retry.
    vi.mocked(endpoints.habits.list).mockRejectedValue(new Error('down'));

    renderPage();

    // A failed load is an error with Retry, not "No archived habits."
    expect(await screen.findByText("Couldn't load archived habits", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText('No archived habits')).not.toBeInTheDocument();

    vi.mocked(endpoints.habits.list).mockResolvedValue([{ id: 4, name: 'Stretching', description: null, is_archived: true, archived_reason: null, archived_document_id: null }] as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Stretching')).toBeInTheDocument();
  });
});
