// Tests for the adapted DeepTutor calendar screen (deeptutor/calendar).
// Transport is mocked at ../transport/api — the boundary the copied
// components actually call — with the same wire shapes the Cortex
// backend routes return (see backend/tests/test_calendar_store_routes.py).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import CalendarPage from '../deeptutor/calendar/components/CalendarPage';
import * as api from '../deeptutor/calendar/transport/api';

vi.mock('../deeptutor/calendar/transport/api', async (importOriginal) => {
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
    createCalendar: vi.fn(),
    updateCalendar: vi.fn(),
    deleteCalendar: vi.fn(),
  };
});

const CALENDAR = {
  id: 'default-cal',
  name: '',
  color: '#2f6fde',
  visible: true,
  position: 0,
  is_default: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function occurrence(partial: Partial<api.Occurrence>): api.Occurrence {
  return {
    id: 'ev1:2026-12-14',
    event_id: 'ev1',
    series_id: null,
    occurrence: '2026-12-14',
    recurring: false,
    calendar_id: 'default-cal',
    title: 'Team meeting',
    notes: '',
    location: '',
    all_day: false,
    start: '2026-12-14T10:00:00Z',
    end: '2026-12-14T11:00:00Z',
    tzid: 'Asia/Kolkata',
    rrule: null,
    reminders: [],
    color: null,
    task_id: null,
    task_workspace_id: null,
    source: 'user',
    reminder_times: [],
    ...partial,
  };
}

describe('CalendarScreen (adapted DeepTutor calendar)', () => {
  beforeEach(() => {
    // jsdom has no matchMedia; the page uses it only to collapse the rail.
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    // jsdom has no ResizeObserver; MonthView uses it only to count lanes.
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    vi.mocked(api.listCalendars).mockResolvedValue({ calendars: [CALENDAR], revision: 1 });
    vi.mocked(api.listOccurrences).mockResolvedValue({ occurrences: [], revision: 1 });
    vi.mocked(api.createEvent).mockResolvedValue({
      event: {
        id: 'ev-new',
        calendar_id: 'default-cal',
        title: 'Focus block',
        notes: '',
        location: '',
        all_day: false,
        start: '2026-12-14T10:00:00Z',
        end: '2026-12-14T11:00:00Z',
        tzid: 'Asia/Kolkata',
        rrule: null,
        exdates: [],
        reminders: [],
        color: null,
        task_id: null,
        task_workspace_id: null,
        series_id: null,
        recurrence_id: null,
        source: 'user',
        created_at: '2026-12-14T00:00:00Z',
        updated_at: '2026-12-14T00:00:00Z',
      },
      revision: 2,
    });
  });

  it('renders an event returned by the API in the month view', async () => {
    vi.mocked(api.listOccurrences).mockResolvedValue({
      occurrences: [occurrence({})],
      revision: 1,
    });
    renderInHub(<CalendarPage />, { hub: 'calendar' });
    expect(await screen.findByText('Team meeting')).toBeInTheDocument();
    expect(api.listOccurrences).toHaveBeenCalled();
  });

  it('renders every occurrence of a repeating event', async () => {
    vi.mocked(api.listOccurrences).mockResolvedValue({
      occurrences: [
        occurrence({ id: 'ev1:2026-12-14', occurrence: '2026-12-14', start: '2026-12-14T10:00:00Z', end: '2026-12-14T11:00:00Z', recurring: true, series_id: 'ev1', rrule: 'FREQ=WEEKLY;COUNT=3' }),
        occurrence({ id: 'ev1:2026-12-21', occurrence: '2026-12-21', start: '2026-12-21T10:00:00Z', end: '2026-12-21T11:00:00Z', recurring: true, series_id: 'ev1', rrule: 'FREQ=WEEKLY;COUNT=3' }),
        occurrence({ id: 'ev1:2026-12-28', occurrence: '2026-12-28', start: '2026-12-28T10:00:00Z', end: '2026-12-28T11:00:00Z', recurring: true, series_id: 'ev1', rrule: 'FREQ=WEEKLY;COUNT=3' }),
      ],
      revision: 1,
    });
    renderInHub(<CalendarPage />, { hub: 'calendar' });
    const found = await screen.findAllByText('Team meeting');
    expect(found.length).toBe(3);
  });

  it('creating an event posts the editor payload to the API', async () => {
    renderInHub(<CalendarPage />, { hub: 'calendar' });
    const newButton = await screen.findByRole('button', { name: 'New event' });
    fireEvent.click(newButton);
    const title = await screen.findByLabelText('Event title');
    fireEvent.change(title, { target: { value: 'Focus block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(api.createEvent).mock.calls[0][0];
    expect(payload.title).toBe('Focus block');
    expect(payload.calendar_id).toBe('default-cal');
    expect(payload.start).toBeTruthy();
    expect(payload.end).toBeTruthy();
  });

  it('opens the event editor from the keyboard (c)', async () => {
    renderInHub(<CalendarPage />, { hub: 'calendar' });
    await screen.findByRole('button', { name: 'New event' });
    fireEvent.keyDown(window, { key: 'c' });
    expect(await screen.findByLabelText('Event title')).toBeInTheDocument();
  });
});
