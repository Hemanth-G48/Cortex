import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CompleteProfile } from '../pages/CompleteProfile';
import { endpoints } from '../services/api';

vi.mock('../hooks/useProfile', () => ({ useProfile: () => ({ loading: false, refresh: vi.fn() }) }));
// Stable like the real provider's useCallback: a fresh vi.fn() per render re-fires every effect that lists `toast`.
const toast = vi.fn();
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../services/api', () => ({
  endpoints: {
    curriculum: { institutions: vi.fn(), programs: vi.fn() },
    enrollment: { summary: vi.fn(), update: vi.fn() },
  },
}));

const institutions = [
  { id: 1, name: 'Alpha University', short_name: 'AU' },
  { id: 2, name: 'Beta College', short_name: 'BC' },
];

const summary = {
  institution_id: 1,
  program_id: 10,
  institution_name: 'Alpha University',
  program_name: 'Old Program',
  subjects: [],
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <CompleteProfile />
    </MemoryRouter>,
  );

describe('FN-26 CompleteProfile enrolment state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.curriculum.institutions).mockResolvedValue(institutions as never);
    vi.mocked(endpoints.enrollment.summary).mockResolvedValue(summary as never);
    vi.mocked(endpoints.curriculum.programs).mockImplementation(async (id: number) =>
      (id === 1
        ? [{ id: 10, name: 'Old Program', code: 'OLD' }]
        : [{ id: 20, name: 'New Program', code: null }]) as never,
    );
  });

  it('p7_complete_profile_program_value_in_list', async () => {
    renderPage();
    const program = (await screen.findByLabelText('Program')) as HTMLSelectElement;
    await waitFor(() => expect(program.value).toBe('10'));

    // Switching institution clears the old program instead of keeping a value that is not in the new list.
    fireEvent.change(screen.getByLabelText('Institution'), { target: { value: '2' } });
    expect(await screen.findByRole('option', { name: 'New Program' })).toBeInTheDocument();
    expect(program.value).toBe('');
    expect(screen.queryByRole('option', { name: /Old Program/ })).not.toBeInTheDocument();
    // A program with no code must not print "(undefined)".
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
  });

  it('p7_complete_profile_enrolment_failure_visible', async () => {
    vi.mocked(endpoints.enrollment.summary).mockRejectedValue(new Error('500'));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your current enrollment');
  });
});

describe('CompleteProfile programs load state (phase 7, F-C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.curriculum.institutions).mockReset().mockResolvedValue(institutions as never);
    vi.mocked(endpoints.curriculum.programs).mockReset();
    vi.mocked(endpoints.enrollment.summary).mockResolvedValue({
      ...summary,
      institution_id: null,
      program_id: null,
      institution_name: null,
      program_name: null,
    } as never);
  });

  it('p7_complete_profile_programs_failed_has_retry', async () => {
    vi.mocked(endpoints.curriculum.programs)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([{ id: 20, name: 'New Program', code: null }] as never);
    renderPage();

    const institution = (await screen.findByLabelText('Institution')) as HTMLSelectElement;
    fireEvent.change(institution, { target: { value: '2' } });

    // A failed programs load is an error with Retry, not "Loading programs…" forever.
    expect(await screen.findByText(/Could not load programs/)).toBeInTheDocument();
    expect(screen.queryByText('Loading programs…')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('option', { name: 'New Program' })).toBeInTheDocument();
  });
});
