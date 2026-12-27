import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn(), content: vi.fn() },
  },
}));

const lab = { id: 2, title: 'Chemistry lab', day_of_week: 1, start_time: '13:00:00', end_time: '15:00:00', event_type: 'class', location: 'Room 4', reference_type: null, reference_id: null, color: null };
const run = { id: 1, title: 'Morning run', day_of_week: 0, start_time: '07:00:00', end_time: '07:30:00', event_type: 'health', location: null, reference_type: null, reference_id: null, color: null };

const renderTab = () => renderE3(<Schedule />, { hub: 'courses', tab: 'timetable' });

describe('E1 Timetable: create, edit, delete, request budget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([run, lab] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([{ id: 10, title: 'Chemistry', color: null, kb_folder_path: null }] as never);
  });

  it('fetches the timetable and the courses once each on mount', async () => {
    renderTab();
    await screen.findByRole('button', { name: 'Delete Morning run' });
    expect(endpoints.schedule.list).toHaveBeenCalledTimes(1);
    expect(endpoints.courses.list).toHaveBeenCalledTimes(1);
    // No colour lookup is needed when no course owns a vault folder.
    expect(endpoints.courses.content).not.toHaveBeenCalled();
  });

  it('creates an event with the server day numbering (Monday is 0) and a linked course', async () => {
    vi.mocked(endpoints.schedule.create).mockResolvedValue({ ...lab, id: 3, title: 'Lecture' } as never);
    const { toast } = renderTab();
    fireEvent.click((await screen.findAllByRole('button', { name: 'New event' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New event' });

    fireEvent.change(within(dialog).getByLabelText(/Event title/), { target: { value: 'Lecture' } });
    fireEvent.change(within(dialog).getByLabelText('Day of week'), { target: { value: '0' } });
    fireEvent.change(within(dialog).getByLabelText(/Course/), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add event' }));

    await waitFor(() => expect(endpoints.schedule.create).toHaveBeenCalledWith({ title: 'Lecture', day_of_week: 0, start_time: '09:00', end_time: '10:00', event_type: 'class', location: null, reference_type: 'course', reference_id: 10 }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Added “Lecture”', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // The list is refetched after the write.
    await waitFor(() => expect(endpoints.schedule.list).toHaveBeenCalledTimes(2));
  });

  it('asks for a title before creating', async () => {
    renderTab();
    fireEvent.click((await screen.findAllByRole('button', { name: 'New event' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New event' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add event' }));
    expect(await within(dialog).findByText('Give the event a title.')).toBeInTheDocument();
    expect(endpoints.schedule.create).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the entry when the server rejects the event', async () => {
    const { ApiError } = await import('../data/errors');
    vi.mocked(endpoints.schedule.create).mockRejectedValue(new ApiError({ kind: 'http', status: 422, method: 'POST', detail: 'Bad time', message: 'API 422: Bad time' }));
    const { toast } = renderTab();
    fireEvent.click((await screen.findAllByRole('button', { name: 'New event' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New event' });
    fireEvent.change(within(dialog).getByLabelText(/Event title/), { target: { value: 'Lecture' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add event' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('Bad time'), 'error', expect.anything()));
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Event title/)).toHaveValue('Lecture');
  });

  it('edits an event from its row: the form is pre-filled and only a PUT is sent', async () => {
    vi.mocked(endpoints.schedule.update).mockResolvedValue({ ...lab, title: 'Chemistry lab B' } as never);
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Chemistry lab' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit event' });
    expect(within(dialog).getByLabelText(/Event title/)).toHaveValue('Chemistry lab');
    expect(within(dialog).getByLabelText('Day of week')).toHaveValue('1');
    expect(within(dialog).getByLabelText('Start time')).toHaveValue('13:00');

    fireEvent.change(within(dialog).getByLabelText(/Event title/), { target: { value: 'Chemistry lab B' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(endpoints.schedule.update).toHaveBeenCalledWith(2, expect.objectContaining({ title: 'Chemistry lab B', day_of_week: 1, start_time: '13:00', end_time: '15:00', location: 'Room 4' })));
    expect(endpoints.schedule.create).not.toHaveBeenCalled();
  });

  it('opens an event for editing from its block in the grid', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /^Chemistry lab, Tuesday 13:00–15:00/ }));
    expect(await screen.findByRole('dialog', { name: 'Edit event' })).toBeInTheDocument();
  });

  it('deletes only after a ConfirmDialog, and Undo records the event again', async () => {
    vi.mocked(endpoints.schedule.delete).mockResolvedValue({ ok: true } as never);
    vi.mocked(endpoints.schedule.create).mockResolvedValue(lab as never);
    const { toast } = renderTab();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete Chemistry lab' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.schedule.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Chemistry lab' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.schedule.delete).toHaveBeenCalledWith(2));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Deleted “Chemistry lab”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })));
    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “Chemistry lab”')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(endpoints.schedule.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chemistry lab', day_of_week: 1, start_time: '13:00:00', end_time: '15:00:00', location: 'Room 4' })));
  });

  it('flags overlapping events with a text badge, not only a colour', async () => {
    vi.mocked(endpoints.schedule.list).mockResolvedValue([run, { ...run, id: 5, title: 'Stretching', start_time: '07:15:00', end_time: '07:45:00' }] as never);
    renderTab();
    await screen.findByRole('button', { name: 'Delete Stretching' });
    expect(screen.getAllByText('Overlaps')).toHaveLength(2);
  });

  it('shows an empty state with the create action when there are no events', async () => {
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    renderTab();
    expect(await screen.findByText('No events scheduled')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New event' }).length).toBeGreaterThan(0);
  });

  it('shows an error with Retry, not raw API text, when the timetable fails to load', async () => {
    const { ApiError } = await import('../data/errors');
    vi.mocked(endpoints.schedule.list).mockRejectedValueOnce(new ApiError({ kind: 'http', status: 500, method: 'GET', message: 'API 500: boom' })).mockResolvedValue([run] as never);
    renderTab();
    expect(await screen.findByText("Couldn't load the timetable")).toBeInTheDocument();
    expect(screen.queryByText(/API 500/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Delete Morning run' })).toBeInTheDocument();
  });
});
