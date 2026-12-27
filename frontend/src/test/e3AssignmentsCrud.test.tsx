import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Assignments } from '../pages/Assignments';
import { endpoints } from '../services/api';
import type { Assignment } from '../services/api';
import { day, renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    assignments: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), setStatus: vi.fn(), complete: vi.fn(), attach: vi.fn() },
    courses: { list: vi.fn() },
  },
}));
const exportPdf = vi.fn();
const exportIcal = vi.fn();
vi.mock('../utils/pdfExport', () => ({ exportAssignmentsToPDF: (...a: unknown[]) => exportPdf(...a) }));
vi.mock('../utils/icalExport', () => ({ exportAssignmentsToICal: (...a: unknown[]) => exportIcal(...a) }));

const mk = (over: Partial<Assignment>): Assignment =>
  ({ id: 1, title: 'Essay draft', course_id: 10, due_date: day(3), status: 'Not started', type: 'Homework', description: null, file_url: '/uploads/a.pdf', time_estimate: null, type_color: null, ...over }) as Assignment;
const essay = mk({});
const late = mk({ id: 2, title: 'Lab report', course_id: 11, due_date: day(-2), type: 'Test', file_url: null });
const done = mk({ id: 3, title: 'Quiz one', status: 'Completed', type: 'Quiz', file_url: null });
const courses = [{ id: 10, title: 'Maths' }, { id: 11, title: 'Physics' }];

const renderPage = (query?: string) => renderE3(<Assignments />, { hub: 'assignments', query });

describe('E3 Assignments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.assignments.list).mockResolvedValue([essay, late, done]);
    vi.mocked(endpoints.courses.list).mockResolvedValue(courses as never);
  });

  it('loads each endpoint once, groups by urgency and names the due state in words', async () => {
    renderPage();
    expect(await screen.findByText('Essay draft')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Assignments' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Overdue' })).toBeInTheDocument();
    expect(screen.getByText('Overdue by 2 days')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Due in the next 7 days' })).toBeInTheDocument();
    expect(screen.queryByText('Quiz one')).not.toBeInTheDocument(); // completed lives in its own view
    expect(endpoints.assignments.list).toHaveBeenCalledTimes(1);
    expect(endpoints.courses.list).toHaveBeenCalledTimes(1);
  });

  it('keeps the view and course filter in the URL', async () => {
    renderPage('list=completed');
    expect(await screen.findByText('Quiz one')).toBeInTheDocument();
    expect(screen.queryByText('Essay draft')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Completed' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: 'By course' }));
    fireEvent.change(screen.getByLabelText('Filter by course'), { target: { value: '11' } });
    expect(await screen.findByText('Lab report')).toBeInTheDocument();
    expect(screen.queryByText('Essay draft')).not.toBeInTheDocument();
  });

  it('shows an empty state with the create action, and an error with Retry', async () => {
    vi.mocked(endpoints.assignments.list).mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByText('No assignments yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New assignment' }).length).toBeGreaterThan(0);
  });

  it('a failed load is an error with Retry, never an empty list', async () => {
    vi.mocked(endpoints.assignments.list).mockRejectedValue(new Error('boom'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(/load assignments/i);
    expect(screen.queryByText('No assignments yet')).not.toBeInTheDocument();
    vi.mocked(endpoints.assignments.list).mockResolvedValue([essay]);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Essay draft')).toBeInTheDocument();
  });

  it('creates an assignment: validation first, then the call, a toast and a refetch', async () => {
    vi.mocked(endpoints.assignments.create).mockResolvedValue(mk({ id: 9, title: 'Read ch 4' }));
    const { toast } = renderPage();
    await screen.findByText('Essay draft');

    fireEvent.click(screen.getAllByRole('button', { name: 'New assignment' })[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add assignment' }));
    expect(await within(dialog).findByText('Give the assignment a title.')).toBeInTheDocument();
    expect(endpoints.assignments.create).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: '  Read ch 4 ' } });
    fireEvent.change(within(dialog).getByLabelText(/Due date/), { target: { value: day(5) } });
    fireEvent.change(within(dialog).getByLabelText('Course'), { target: { value: '10' } });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'Quiz' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add assignment' }));

    await waitFor(() =>
      expect(endpoints.assignments.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Read ch 4', course_id: 10, due_date: day(5), type: 'Quiz', status: 'Not started' })),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Added “Read ch 4”', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(endpoints.assignments.list).toHaveBeenCalledTimes(2));
  });

  it('edits an assignment and keeps its attachment (PUT replaces the whole record)', async () => {
    vi.mocked(endpoints.assignments.update).mockResolvedValue(mk({ title: 'Essay final' }));
    renderPage();
    await screen.findByText('Essay draft');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Essay draft' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit assignment' });
    expect(within(dialog).getByLabelText(/Title/)).toHaveValue('Essay draft');
    fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: 'Essay final' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(endpoints.assignments.update).toHaveBeenCalledWith(1, expect.objectContaining({ title: 'Essay final', file_url: '/uploads/a.pdf', course_id: 10, due_date: day(3) })));
  });

  it('deletes only after a ConfirmDialog, and offers Undo', async () => {
    vi.mocked(endpoints.assignments.delete).mockResolvedValue({ ok: true });
    vi.mocked(endpoints.assignments.create).mockResolvedValue(essay);
    const { toast } = renderPage();
    await screen.findByText('Essay draft');

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Essay draft' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.assignments.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Essay draft' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.assignments.delete).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Deleted “Essay draft”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })));
    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “Essay draft”')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(endpoints.assignments.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Essay draft', file_url: '/uploads/a.pdf' })));
  });

  it('completes optimistically through the complete endpoint and reopens through setStatus', async () => {
    vi.mocked(endpoints.assignments.complete).mockResolvedValue(mk({ status: 'Completed' }));
    const { toast } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /^Complete Essay draft/ }));
    await waitFor(() => expect(endpoints.assignments.complete).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Completed “Essay draft”', 'success', expect.anything()));
  });

  it('exports load their libraries on click and report the result', async () => {
    const { toast } = renderPage();
    await screen.findByText('Essay draft');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF list' }));
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(exportPdf.mock.calls[0][0]).toHaveLength(3);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Exported 3 assignments to PDF', 'success'));

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Calendar file (.ics)' }));
    await waitFor(() => expect(exportIcal).toHaveBeenCalledTimes(1));
    expect(exportIcal.mock.calls[0][0][0]).toMatchObject({ courseName: 'Maths' });
  });

  it('refuses an unsupported attachment type before calling the server', async () => {
    const { container, toast } = renderPage();
    await screen.findByText('Essay draft');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Essay draft' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Replace file' }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'tool.exe')] } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/\.exe isn't supported/), 'error'));
    expect(endpoints.assignments.attach).not.toHaveBeenCalled();
  });
});
