// FE-D4: the redesigned calendar's behaviour (transport mocked at the boundary, like calendarScreen.test).
// Covers what the redesign added: error state with Retry, success toasts, ConfirmDialog + Undo on delete,
// the keyboard "Schedule" path for tasks, no duplicate GETs, and the shell reminder runtime sharing cache keys.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, screen, fireEvent, waitFor, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CalendarPage from '../deeptutor/calendar/components/CalendarPage';
import { useCalendars } from '../deeptutor/calendar/store/calendar-store';
import { CalendarRuntime } from '../deeptutor/calendar/reminders/CalendarRuntime';
import * as api from '../deeptutor/calendar/transport/api';
import { ApiError } from '../data/errors';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { endpoints } from '../services/api';
import { renderInHub } from './renderInHub';

vi.mock('../deeptutor/calendar/transport/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../deeptutor/calendar/transport/api')>();
  return {
    ...actual,
    listCalendars: vi.fn(),
    listOccurrences: vi.fn(),
    createEvent: vi.fn(),
    updateEvent: vi.fn(),
    deleteEvent: vi.fn(),
    searchEvents: vi.fn(),
    restoreEvent: vi.fn(),
  };
});

const CALENDAR = {
  id: 'default-cal', name: '', color: '#2f6fde', visible: true, position: 0, is_default: true,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};

function occurrence(partial: Partial<api.Occurrence> = {}): api.Occurrence {
  const start = new Date();
  start.setHours(10, 0, 0, 0);
  const end = new Date(start.getTime() + 3600_000);
  return {
    id: 'ev1:x', event_id: 'ev1', series_id: null, occurrence: start.toISOString(), recurring: false,
    calendar_id: 'default-cal', title: 'Team meeting', notes: '', location: 'Room 4', all_day: false,
    start: start.toISOString(), end: end.toISOString(), tzid: 'UTC', rrule: null, reminders: [], color: null,
    task_id: null, task_workspace_id: null, source: 'user', reminder_times: [], ...partial,
  };
}

const task = (id: number, title: string) => ({ id, title, status: 'Not started', due_date: '2026-12-20', priority_tag: null, subject_tag: null, project_id: null, user_id: 1 });

function renderCalendar() {
  const toast = vi.fn();
  const view = renderInHub(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>
        <CalendarPage />
      </ConfirmProvider>
    </ToastContext.Provider>,
    { hub: 'calendar' },
  );
  return { ...view, toast };
}

describe('Calendar (FE-D4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    vi.mocked(api.listCalendars).mockResolvedValue({ calendars: [CALENDAR], revision: 1 });
    vi.mocked(api.listOccurrences).mockResolvedValue({ occurrences: [occurrence()], revision: 1 });
    vi.mocked(api.createEvent).mockResolvedValue({ event: {} as api.CalendarEvent, revision: 2 });
    vi.mocked(api.deleteEvent).mockResolvedValue({ revision: 3, undo_token: 'tok-1' });
    vi.mocked(api.restoreEvent).mockResolvedValue({ revision: 4 });
    vi.spyOn(endpoints.tasks, 'list').mockResolvedValue([task(7, 'Write essay')] as never);
    vi.spyOn(endpoints.projects, 'list').mockResolvedValue([] as never);
  });

  it('shows an error state with Retry (never raw API text) when the calendar cannot load', async () => {
    vi.mocked(api.listOccurrences).mockRejectedValueOnce(
      new ApiError({ kind: 'http', status: 500, detail: null, method: 'GET', message: 'API 500: boom' }),
    );
    renderCalendar();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load calendar.');
    expect(screen.queryByText(/API 500/)).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Team meeting')).toBeInTheDocument();
  });

  it('creating an event toasts success and closes the editor', async () => {
    const { toast } = renderCalendar();
    fireEvent.click(await screen.findByRole('button', { name: 'New event' }));
    fireEvent.change(await screen.findByLabelText('Event title'), { target: { value: 'Focus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Event created', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a failed save keeps the editor open and shows the server message', async () => {
    vi.mocked(api.createEvent).mockRejectedValueOnce(
      new ApiError({ kind: 'http', status: 422, detail: 'Title is too long', method: 'POST', message: 'API 422: Title is too long' }),
    );
    const { toast } = renderCalendar();
    fireEvent.click(await screen.findByRole('button', { name: 'New event' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Title is too long')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("Couldn't save the event: Title is too long"), 'error', expect.anything());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('delete asks first, then toasts with an Undo that restores the event', async () => {
    const { toast } = renderCalendar();
    fireEvent.click(await screen.findByRole('tab', { name: 'Agenda' }));
    fireEvent.click(await screen.findByText('Team meeting'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete event' }));
    // nothing is deleted until confirmed
    expect(api.deleteEvent).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Delete event?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete event' }));
    await waitFor(() => expect(api.deleteEvent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [message, type, options] = toast.mock.calls.find(c => c[0] === 'Event deleted')!;
    expect([message, type]).toEqual(['Event deleted', 'success']);
    options.action.onAction();
    await waitFor(() => expect(api.restoreEvent).toHaveBeenCalledWith('tok-1'));
  });

  it('cancelling the delete confirmation deletes nothing', async () => {
    renderCalendar();
    fireEvent.click(await screen.findByRole('tab', { name: 'Agenda' }));
    fireEvent.click(await screen.findByText('Team meeting'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete event' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete event?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete event?' })).not.toBeInTheDocument());
    expect(api.deleteEvent).not.toHaveBeenCalled();
  });

  it('a task can be scheduled without dragging: Schedule creates one task-linked block', async () => {
    const { toast } = renderCalendar();
    fireEvent.click(await screen.findByRole('tab', { name: 'Week' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Schedule “Write essay”' }));
    const dialog = await screen.findByRole('dialog', { name: 'Schedule task' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(api.createEvent).mock.calls[0][0];
    expect(payload).toMatchObject({ title: 'Write essay', task_id: '7', all_day: false });
    expect(new Date(payload.end!).getTime() - new Date(payload.start!).getTime()).toBe(45 * 60_000);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('Blocked “Write essay”'), 'success', undefined));
  });

  it('"New task" opens the shared task form', async () => {
    renderCalendar();
    fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
    expect(await screen.findByRole('dialog', { name: 'Add New Task' })).toBeInTheDocument();
  });

  it('each list is requested once on mount, including with the shell reminder runtime mounted', async () => {
    vi.spyOn(endpoints.assignments, 'list').mockResolvedValue([] as never);
    vi.spyOn(endpoints.exams, 'list').mockResolvedValue([] as never);
    const toast = vi.fn();
    renderInHub(
      <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
        <ConfirmProvider>
          <CalendarRuntime />
          <CalendarPage />
        </ConfirmProvider>
      </ToastContext.Provider>,
      { hub: 'calendar' },
    );
    await screen.findByText('Team meeting');
    expect(endpoints.tasks.list).toHaveBeenCalledTimes(1);
    expect(endpoints.assignments.list).toHaveBeenCalledTimes(1);
    expect(endpoints.exams.list).toHaveBeenCalledTimes(1);
    expect(api.listOccurrences).toHaveBeenCalledTimes(1);
    expect(api.listCalendars).toHaveBeenCalledTimes(1);
  });

  it('does not poll the calendars list at idle (steady-state budget <= 4 req/min)', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useCalendars());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(api.listCalendars).toHaveBeenCalledTimes(1);
      expect(result.current.data?.[0]?.id).toBe('default-cal');

      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(api.listCalendars).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the reminder runtime renders no overlay of its own (reminders are design toasts)', () => {
    vi.spyOn(endpoints.assignments, 'list').mockResolvedValue([] as never);
    vi.spyOn(endpoints.exams, 'list').mockResolvedValue([] as never);
    const { container } = render(<MemoryRouter><CalendarRuntime /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});
