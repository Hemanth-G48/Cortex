import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Admin } from '../pages/Admin';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    admin: {
      allInstitutions: vi.fn(),
      createInstitution: vi.fn(),
      toggleInstitution: vi.fn(),
      createProgram: vi.fn(),
      createSubject: vi.fn(),
      createUnit: vi.fn(),
    },
    curriculum: {
      programs: vi.fn().mockResolvedValue([]),
      subjects: vi.fn().mockResolvedValue([]),
      units: vi.fn().mockResolvedValue([]),
    },
  },
}));

describe('Admin page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.admin.allInstitutions).mockReset();
  });

  it('p7_admin_failed_institutions_has_retry', async () => {
    vi.mocked(endpoints.admin.allInstitutions)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([
        { id: 1, name: 'National University', short_name: 'NU', description: null, is_active: true, created_at: null },
      ] as never);

    render(<MemoryRouter><Admin /></MemoryRouter>);

    // A failed load shows an error with Retry, not a skeleton that never clears.
    expect(await screen.findByText('Could not load institutions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('National University')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Could not load institutions')).not.toBeInTheDocument();
  });
});
