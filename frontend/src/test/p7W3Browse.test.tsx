import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Browse } from '../pages/Browse';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    curriculum: {
      institutions: vi.fn(),
      programs: vi.fn(),
      subjects: vi.fn(),
    },
  },
}));

const institution = { id: 1, name: 'National University of Science', short_name: 'NUS', description: null, is_active: true, created_at: null };

const renderBrowse = () => render(<MemoryRouter><Browse /></MemoryRouter>);

describe('Browse page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.curriculum.institutions).mockReset();
    vi.mocked(endpoints.curriculum.programs).mockResolvedValue([] as never);
    vi.mocked(endpoints.curriculum.subjects).mockResolvedValue([] as never);
  });

  it('p7_browse_failed_level_has_retry', async () => {
    vi.mocked(endpoints.curriculum.institutions)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([institution] as never);

    renderBrowse();

    // A failed level shows its own error and Retry, not a skeleton that spins forever.
    expect(await screen.findByText('Could not load institutions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('National University of Science')).toBeInTheDocument();
    expect(screen.queryByText('Could not load institutions')).not.toBeInTheDocument();
  });
});
