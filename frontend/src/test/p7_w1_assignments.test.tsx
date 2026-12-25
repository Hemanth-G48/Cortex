import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Assignments } from '../pages/Assignments';
import { endpoints } from '../services/api';
import type { Assignment } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    assignments: {
      list: vi.fn(),
      setStatus: vi.fn(),
      complete: vi.fn(),
      attach: vi.fn(),
    },
    courses: { list: vi.fn().mockResolvedValue([]) },
  },
}));

const open: Assignment = {
  id: 1,
  title: 'Essay draft',
  course_id: 10,
  due_date: '2026-12-30',
  status: 'Not started',
  type: 'Homework',
  description: null,
  file_url: null,
} as unknown as Assignment;

const renderPage = () =>
  render(
    <MemoryRouter>
      <Assignments />
    </MemoryRouter>,
  );

describe('FN-17 Assignments failures are visible', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.assignments.list).mockResolvedValue([open]);
    vi.mocked(endpoints.courses.list).mockResolvedValue([]);
  });

  it('p7_assignments_complete_failure_visible', async () => {
    vi.mocked(endpoints.assignments.complete).mockRejectedValueOnce(new Error('500'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Complete' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could not mark this assignment complete/);
    // Still open: the row was not marked complete.
    expect(screen.getByRole('button', { name: 'Complete' })).toBeEnabled();
  });

  it('p7_assignments_attach_failure_visible', async () => {
    vi.mocked(endpoints.assignments.attach).mockRejectedValueOnce(new Error('413'));
    const { container } = renderPage();

    await screen.findByText('Essay draft');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'essay.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/File was not attached/));
    expect(screen.queryByText(/uploading…/)).not.toBeInTheDocument();
  });
});
