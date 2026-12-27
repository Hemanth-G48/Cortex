// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/store/calendar-store.ts @ 1961fbe
// Modified for Cortex: the upstream revision counter and SSE sync are replaced by
// the app's request cache (data/useRequest): the calendar list and each view's
// range are cached requests under the ['calendar', …] prefix, and every mutation
// (data/useMutation) invalidates that prefix, so views refetch once and never
// duplicate a request. The calendar list is polled while the tab is visible.

import { useRequest, type UseRequestResult } from '../../../data/useRequest'
import { listCalendars, listOccurrences, type CalendarEntry, type Occurrence } from '../transport/api'

/** Cache prefix every calendar mutation invalidates. */
export const CALENDAR_KEY = ['calendar'] as const

const CALENDARS_POLL_MS = 15_000

export function useCalendars(): UseRequestResult<CalendarEntry[]> {
  return useRequest<CalendarEntry[]>(
    [...CALENDAR_KEY, 'calendars'],
    signal =>
      listCalendars(signal).then(response =>
        [...response.calendars].sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at)),
      ),
    { pollMs: CALENDARS_POLL_MS },
  )
}

export interface CalendarRange {
  start: string
  end: string
  tz: string
}

/** A view's instances; the previous range stays on screen while the next one loads. */
export function useOccurrences(range: CalendarRange): UseRequestResult<Occurrence[]> & { stale: boolean } {
  const request = useRequest<Occurrence[]>(
    [...CALENDAR_KEY, 'events', range.start, range.end, range.tz],
    signal => listOccurrences(range, signal).then(response => response.occurrences),
    { keepPreviousData: true },
  )
  return { ...request, stale: request.isFetching && request.data !== undefined }
}
