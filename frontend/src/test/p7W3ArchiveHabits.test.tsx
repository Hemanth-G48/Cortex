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
    vi.mocked(endpoints.habits.list)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([{ id: 4, name: 'Stretching', description: null, archived_reason: null, archived_document_id: null }] as never);

    renderPage();

    // A failed load is an error with Retry, not "No archived habits."
    expect(await screen.findByText('Could not load archived habits')).toBeInTheDocument();
    expect(screen.queryByText('No archived habits.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Stretching')).toBeInTheDocument();
  });
});
