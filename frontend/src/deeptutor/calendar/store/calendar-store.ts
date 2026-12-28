// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/store/calendar-store.ts @ 1961fbe
// Modified for Cortex: the upstream revision counter and SSE sync are replaced by
// the app's request cache (data/useRequest): the calendar list and each view's
// range are cached requests under the ['calendar', …] prefix, and every mutation
// (data/useMutation) invalidates that prefix, so views refetch once and never
// duplicate a request. The calendar list refetches on mount and after every
// mutation; nothing polls in the background (15 s stopped: 4 req/min on /calendar
// pushed the hub over the steady-state idle budget, Stage J plan 9.2-21).

import { useRequest, type UseRequestResult } from '../../../data/useRequest'
import { listCalendars, listOccurrences, type CalendarEntry, type Occurrence } from '../transport/api'

/** Cache prefix every calendar mutation invalidates. */
export const CALENDAR_KEY = ['calendar'] as const

export function useCalendars(): UseRequestResult<CalendarEntry[]> {
  return useRequest<CalendarEntry[]>(
    [...CALENDAR_KEY, 'calendars'],
    signal =>
      listCalendars(signal).then(response =>
        [...response.calendars].sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at)),
      ),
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
