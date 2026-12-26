import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Subjects } from '../pages/Subjects';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    subjects: { list: vi.fn() },
    kb: {
      autoSubjects: { preview: vi.fn(), detect: vi.fn() },
      stats: vi.fn(),
    },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><Subjects /></MemoryRouter>);

describe('Subjects page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // mockReset drops any leftover *Once queue from a test that exited early.
    vi.mocked(endpoints.subjects.list).mockReset();
    vi.mocked(endpoints.kb.autoSubjects.preview).mockResolvedValue(null as never);
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 3 } as never);
  });

  it('p7_subjects_failed_load_not_empty', async () => {
    vi.mocked(endpoints.subjects.list)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({
        items: [{ id: 7, status: 'confirmed', semester: null, parsed: { title: 'Biology', units: [] }, topics_count: 0, curriculum_subject_id: null }],
      } as never);

    renderPage();

    // A failed load must not be presented as an empty list.
    expect(await screen.findByText('Could not load subjects')).toBeInTheDocument();
    expect(screen.queryByText('No subjects yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Biology')).toBeInTheDocument();
    expect(screen.queryByText('Could not load subjects')).not.toBeInTheDocument();
  });

  it('still shows the empty state when the list genuinely has no items', async () => {
    vi.mocked(endpoints.subjects.list).mockResolvedValue({ items: [] } as never);
    renderPage();
    expect(await screen.findByText('No subjects yet')).toBeInTheDocument();
  });
});
