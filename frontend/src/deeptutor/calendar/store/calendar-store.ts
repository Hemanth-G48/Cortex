// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/store/calendar-store.ts @ 1961fbe
// Modified for Cortex: dropped the SSE /stream sync, workspace layers and
// task blocks (Cortex has neither); refresh is focus-poll only. The
// revision/occurrences hooks keep the upstream shape.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  listCalendars,
  listOccurrences,
  type CalendarEntry,
  type Occurrence,
} from '../transport/api'

/**
 * The calendar's live state. One revision counter, kept current by every
 * mutation's response, drives refetches; the calendars list is shared,
 * while each view fetches its own range.
 */

let generation = 0
let revision = 0
let calendars: CalendarEntry[] | null = null
let calendarsError = false
let loadedRevision = -1
let loading: Promise<void> | undefined
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach(listener => listener())
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Record a revision the server reported; newer ones trigger refetches. */
export function noteCalendarRevision(next: number) {
  if (next <= revision) return
  revision = next
  emit()
}

export function refreshCalendars(): Promise<void> {
  if (loading) return loading
  const currentGeneration = generation
  loading = (async () => {
    try {
      const response = await listCalendars()
      if (generation !== currentGeneration) return
      calendars = [...response.calendars].sort(
        (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at)
      )
      calendarsError = false
      loadedRevision = response.revision
      revision = Math.max(revision, response.revision)
    } catch {
      if (generation !== currentGeneration) return
      calendarsError = true
    } finally {
      if (generation === currentGeneration) {
        loading = undefined
        emit()
        // A mutation may have overtaken this in-flight response, but the
        // next focus poll / mutation refetches anyway. Re-invoking here
        // would spin: if the server revision never reaches the local
        // counter (mocked transport, lagging replica), each immediate
        // retry re-renders every subscriber and React aborts with
        // "Maximum update depth exceeded".
      }
    }
  })()
  return loading
}

let owners = 0
let stop: (() => void) | undefined

/**
 * Cortex adaptation: no SSE stream (that arrives with the reminder
 * runtime in step 4). While the calendar is open, refetch the calendars
 * list when the window regains focus or every 15s; mutations already
 * advance the revision via their responses.
 */
export function startCalendarSync(): () => void {
  if (++owners === 1) {
    const poll = () => {
      if (!document.hidden) void refreshCalendars()
    }
    const fallback = setInterval(poll, 15_000)
    window.addEventListener('focus', poll)
    stop = () => {
      clearInterval(fallback)
      window.removeEventListener('focus', poll)
    }
  }
  return () => {
    if (--owners === 0) {
      stop?.()
      stop = undefined
      generation++
      revision = 0
      calendars = null
      calendarsError = false
      loadedRevision = -1
      loading = undefined
      emit()
    }
  }
}

export function useCalendarRevision(): number {
  return useSyncExternalStore(
    subscribe,
    () => revision,
    () => 0
  )
}

export function useCalendars(): { calendars: CalendarEntry[] | null; error: boolean } {
  const current = useCalendarRevision()
  const snapshot = useSyncExternalStore(
    subscribe,
    () => calendars,
    () => null
  )
  const error = useSyncExternalStore(
    subscribe,
    () => calendarsError,
    () => false
  )
  useEffect(() => {
    if (loadedRevision < current || calendars === null) void refreshCalendars()
  }, [current])
  return { calendars: snapshot, error }
}

export interface CalendarRange {
  start: string
  end: string
  tz: string
}

/** A view's instances; the previous range stays on screen while the next loads. */
export function useOccurrences(range: CalendarRange) {
  const current = useCalendarRevision()
  const [state, setState] = useState<{
    key: string
    occurrences: Occurrence[]
    revision: number
  } | null>(null)
  const [error, setError] = useState(false)
  const key = `${range.start}|${range.end}|${range.tz}`
  const [nonce, setNonce] = useState(0)
  const loaded = useRef<{ key: string; revision: number; nonce: number } | null>(null)
  useEffect(() => {
    // A response already as new as the account revision needs no second fetch.
    const last = loaded.current
    if (last && last.key === key && last.revision >= current && last.nonce === nonce) return
    const controller = new AbortController()
    listOccurrences(range, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return
        loaded.current = { key, revision: response.revision, nonce }
        setState({ key, occurrences: response.occurrences, revision: response.revision })
        setError(false)
        noteCalendarRevision(response.revision)
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(Boolean(reason))
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key spells out the range
  }, [key, current, nonce])
  const retry = useCallback(() => setNonce(value => value + 1), [])
  return {
    occurrences: state?.occurrences ?? null,
    revision: state?.revision ?? -1,
    stale: state !== null && state.key !== key,
    error,
    retry,
  }
}
