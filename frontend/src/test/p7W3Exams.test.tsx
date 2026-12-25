import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Exams } from '../pages/Exams';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    exams: { list: vi.fn(), create: vi.fn() },
    courses: { list: vi.fn() },
    kb: { stats: vi.fn() },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><Exams /></MemoryRouter>);
const course = { id: 1, title: 'Maths' };

describe('Exams page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.exams.list).mockReset();
    vi.mocked(endpoints.exams.create).mockReset();
    vi.mocked(endpoints.courses.list).mockResolvedValue([course] as never);
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 3 } as never);
  });

  it('p7_exams_failed_load_not_empty', async () => {
    vi.mocked(endpoints.exams.list)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([{ id: 5, title: 'Midterm', course_id: 1, date: '2026-12-30', status: 'Upcoming' }] as never);

    renderPage();

    expect(await screen.findByText(/Could not load exams/)).toBeInTheDocument();
    expect(screen.queryByText('No exams yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Midterm')).toBeInTheDocument();
  });

  it('p7_exams_create_retry_resubmits_the_create', async () => {
    vi.mocked(endpoints.exams.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.exams.create)
      .mockRejectedValueOnce(new Error('409'))
      .mockResolvedValueOnce({ id: 9 } as never);

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '+ New Exam' }));
    fireEvent.change(screen.getByPlaceholderText('Exam title'), { target: { value: 'Final' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(/Could not create the exam/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    // Retry must send the create again, not just reload the list.
    expect(await screen.findByText('No exams yet')).toBeInTheDocument();
    expect(endpoints.exams.create).toHaveBeenCalledTimes(2);
  });
});
