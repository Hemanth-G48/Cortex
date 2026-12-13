// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/transport/api.ts @ 1961fbe
// Modified for Cortex: transport via plain fetch to /api/calendar (no
// workspace scoping, no auth redirect); dropped /stream, /layers and
// /task-blocks (Cortex has no workspaces or task board; SSE arrives
// with the reminder runtime in step 4).

/**
 * The calendar's wire contract (`/api/calendar`). Timed `start`/`end`
 * are UTC instants (`…Z`); all-day ones are local `YYYY-MM-DD` dates
 * with an exclusive end.
 */

export type EditScope = 'this' | 'following' | 'all'
export type EventOrigin = 'user' | 'dito' | 'import'

export interface CalendarEntry {
  id: string
  /** Empty for the default calendar: the UI names it. */
  name: string
  color: string
  visible: boolean
  position: number
  is_default: boolean
  created_at: string
  updated_at: string
}

export interface EventFields {
  calendar_id: string | null
  title: string
  notes: string
  location: string
  all_day: boolean
  start: string
  end: string
  tzid: string
  rrule: string | null
  /** Minutes before the start; all-day events may go negative (into the day). */
  reminders: number[]
  color: string | null
  task_id: string | null
  task_workspace_id: string | null
}

export type EventInput = Partial<EventFields> & Pick<EventFields, 'start' | 'end'>

export interface CalendarEvent extends Omit<EventFields, 'calendar_id'> {
  id: string
  calendar_id: string
  exdates: string[]
  series_id: string | null
  recurrence_id: string | null
  source: EventOrigin
  created_at: string
  updated_at: string
}

export interface SearchHit extends CalendarEvent {
  next_start: string | null
}

export interface Occurrence extends Omit<EventFields, 'calendar_id'> {
  reminder_times: string[]
  /** Unique per instance. */
  id: string
  /** The row to change: the series master, or the override that replaced this instance. */
  event_id: string
  series_id: string | null
  /** The instance's original start: its identity inside the series. */
  occurrence: string
  recurring: boolean
  calendar_id: string
  source: EventOrigin
}

const endpoint = '/api/calendar'

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${endpoint}${path}`, {
    cache: 'no-store',
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  })
  if (!response.ok) {
    let detail = ''
    try {
      detail = String((await response.json())?.detail ?? '')
    } catch {
      /* no body */
    }
    throw new CalendarRequestError(response.status, detail)
  }
  return response.json() as Promise<T>
}

export class CalendarRequestError extends Error {
  readonly status: number
  readonly detail: string
  constructor(status: number, detail: string) {
    super(detail || `Calendar request failed (${status})`)
    this.status = status
    this.detail = detail
  }
}

function query(params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value != null) search.set(key, value)
  const text = search.toString()
  return text ? `?${text}` : ''
}

export function listCalendars(signal?: AbortSignal) {
  return json<{ calendars: CalendarEntry[]; revision: number }>('/calendars', { signal })
}
export function createCalendar(payload: { name: string; color: string }) {
  return json<{ calendar: CalendarEntry; revision: number }>('/calendars', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}
export function updateCalendar(
  id: string,
  changes: Partial<Pick<CalendarEntry, 'name' | 'color' | 'visible' | 'position'>>
) {
  return json<{ calendar: CalendarEntry; revision: number }>(
    `/calendars/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(changes),
    }
  )
}
export function deleteCalendar(id: string) {
  return json<{ revision: number }>(`/calendars/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function listOccurrences(
  range: { start: string; end: string; tz: string },
  signal?: AbortSignal
) {
  return json<{ occurrences: Occurrence[]; revision: number }>(`/events${query(range)}`, { signal })
}
export function createEvent(input: EventInput) {
  return json<{ event: CalendarEvent; revision: number }>('/events', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}
export function updateEvent(
  id: string,
  changes: Partial<EventFields>,
  options: { scope?: EditScope; occurrence?: string | null } = {}
) {
  return json<{ revision: number }>(`/events/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      changes,
      scope: options.scope ?? 'all',
      occurrence: options.occurrence ?? null,
    }),
  })
}
export function deleteEvent(
  id: string,
  options: { scope?: EditScope; occurrence?: string | null } = {}
) {
  return json<{ revision: number; undo_token: string }>(
    `/events/${encodeURIComponent(id)}${query({ scope: options.scope ?? 'all', occurrence: options.occurrence })}`,
    { method: 'DELETE' }
  )
}
export function searchEvents(q: string, signal?: AbortSignal) {
  return json<{ events: SearchHit[] }>(`/search${query({ q, limit: '50' })}`, { signal })
}
export function restoreEvent(token: string) {
  return json<{ revision: number }>(`/undo/${encodeURIComponent(token)}`, { method: 'POST' })
}
