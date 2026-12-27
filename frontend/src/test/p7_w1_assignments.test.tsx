import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Assignments } from '../pages/Assignments';
import { endpoints } from '../services/api';
import type { Assignment } from '../services/api';
import { day, renderE3 } from './e3Harness';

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
  due_date: day(3),
  status: 'Not started',
  type: 'Homework',
  description: null,
  file_url: null,
} as unknown as Assignment;

const renderPage = () => renderE3(<Assignments />, { hub: 'assignments' });

// E3: failures are no longer an inline banner inside the page; they are an error toast that carries the
// server's message and a Retry action (useMutation). The invariant is unchanged: a failure is visible and the row stays open.
describe('FN-17 Assignments failures are visible', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.assignments.list).mockResolvedValue([open]);
    vi.mocked(endpoints.courses.list).mockResolvedValue([]);
  });

  it('p7_assignments_complete_failure_visible', async () => {
    vi.mocked(endpoints.assignments.complete).mockRejectedValueOnce(new Error('500'));
    const { toast } = renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /^Complete Essay draft/ }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Couldn't update the assignment/), 'error', expect.anything()));
    // Still open: the optimistic change was rolled back and the row can be completed again.
    expect(await screen.findByRole('button', { name: /^Complete Essay draft/ })).toBeEnabled();
  });

  it('p7_assignments_attach_failure_visible', async () => {
    vi.mocked(endpoints.assignments.attach).mockRejectedValueOnce(new Error('413'));
    const { container, toast } = renderPage();

    await screen.findByText('Essay draft');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Essay draft' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Attach file' }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'essay.pdf', { type: 'application/pdf' })] } });

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Couldn't attach the file/), 'error', expect.anything()));
    expect(endpoints.assignments.attach).toHaveBeenCalledWith(1, expect.any(File));
  });
});
