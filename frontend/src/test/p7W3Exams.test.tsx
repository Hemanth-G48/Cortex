import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Exams } from '../pages/Exams';
import { endpoints } from '../services/api';
import { day, renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    exams: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn() },
  },
}));

const renderPage = () => renderE3(<Exams />, { hub: 'exams' });
const course = { id: 1, title: 'Maths' };
const midterm = { id: 5, title: 'Midterm', course_id: 1, date: day(10), status: 'Not started' };

describe('Exams page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.exams.list).mockReset();
    vi.mocked(endpoints.exams.create).mockReset();
    vi.mocked(endpoints.exams.delete).mockReset();
    vi.mocked(endpoints.courses.list).mockResolvedValue([course] as never);
  });

  // E3: the load error is an ErrorState (role alert, "Couldn't load exams") with Retry, same invariant as before.
  it('p7_exams_failed_load_not_empty', async () => {
    vi.mocked(endpoints.exams.list)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([midterm] as never);

    renderPage();

    expect(await screen.findByText(/Couldn't load exams/)).toBeInTheDocument();
    expect(screen.queryByText('No exams yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('button', { name: 'Delete Midterm' })).toBeInTheDocument();
  });

  // E3: a create failure is an error toast with Retry (useMutation) while the dialog stays open with the typed values;
  // Retry re-sends the create, it does not just reload the list.
  it('p7_exams_create_retry_resubmits_the_create', async () => {
    vi.mocked(endpoints.exams.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.exams.create)
      .mockRejectedValueOnce(new Error('409'))
      .mockResolvedValueOnce({ id: 9, title: 'Final', course_id: 1, date: day(20), status: 'Not started' } as never);

    const { toast } = renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'New exam' }))[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Exam title/), { target: { value: 'Final' } });
    fireEvent.change(within(dialog).getByLabelText(/Course/), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByLabelText(/Date/), { target: { value: day(20) } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add exam' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Couldn't add the exam/), 'error', expect.anything()));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const retry = toast.mock.calls.find((c) => String(c[0]).startsWith("Couldn't add the exam"))?.[2].action.onAction as () => void;
    retry();
    await waitFor(() => expect(endpoints.exams.create).toHaveBeenCalledTimes(2));
  });

  it('requires a date and a course before it creates anything', async () => {
    vi.mocked(endpoints.exams.list).mockResolvedValue([] as never);
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'New exam' }))[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Exam title/), { target: { value: 'Final' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add exam' }));
    expect(await within(dialog).findByText('Choose a course.')).toBeInTheDocument();
    expect(within(dialog).getByText('Pick the exam date.')).toBeInTheDocument();
    expect(endpoints.exams.create).not.toHaveBeenCalled();
  });

  it('lists exams once, upcoming and past, with a delete that asks first and offers Undo; no Edit control exists', async () => {
    const past = { id: 6, title: 'Quiz zero', course_id: 1, date: day(-4), status: 'Completed' };
    vi.mocked(endpoints.exams.list).mockResolvedValue([midterm, past] as never);
    vi.mocked(endpoints.exams.delete).mockResolvedValue({ ok: true });
    vi.mocked(endpoints.exams.create).mockResolvedValue(midterm as never);
    const { toast } = renderPage();

    expect(await screen.findByRole('button', { name: 'Delete Midterm' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Upcoming' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Past' })).toBeInTheDocument();
    expect(screen.getByText('In 10 days')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(endpoints.exams.list).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Midterm' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.exams.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Midterm' }));
    const confirm = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.exams.delete).toHaveBeenCalledWith(5));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Deleted “Midterm”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })));
  });
});
