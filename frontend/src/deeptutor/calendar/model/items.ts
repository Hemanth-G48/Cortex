// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/model/items.ts @ 1961fbe
// Modified for Cortex: events only — the task-board, review, automation
// and footprint layers are DeepTutor workspace concepts Cortex does not
// have, so buildItems takes occurrences + calendars and nothing else.

import type { CalendarEntry, Occurrence } from '../transport/api'
import { DEFAULT_EVENT_COLOR } from './palette'
import {
  addDays,
  dateKey,
  daysBetween,
  fromDateKey,
  minutesIntoDay,
  MINUTES_PER_DAY,
  type DateKey,
} from './dates'

/** Everything a view draws, in one shape: the account's events. */

export { DEFAULT_EVENT_COLOR }

interface ItemBase {
  key: string
  title: string
  color: string
  allDay: boolean
  /** Timed: real instants. All-day: local midnight of the first day / exclusive end. */
  start: Date
  end: Date
}
export interface EventItem extends ItemBase {
  kind: 'event'
  occurrence: Occurrence
  calendar?: CalendarEntry
}
export type CalendarItem = EventItem

export function occurrenceBounds(occurrence: Pick<Occurrence, 'all_day' | 'start' | 'end'>): {
  start: Date
  end: Date
} {
  if (occurrence.all_day)
    return { start: fromDateKey(occurrence.start), end: fromDateKey(occurrence.end) }
  return { start: new Date(occurrence.start), end: new Date(occurrence.end) }
}

export function eventItem(occurrence: Occurrence, calendar: CalendarEntry | undefined): EventItem {
  const { start, end } = occurrenceBounds(occurrence)
  return {
    kind: 'event',
    key: `event:${occurrence.id}`,
    title: occurrence.title,
    color: occurrence.color ?? calendar?.color ?? DEFAULT_EVENT_COLOR,
    allDay: occurrence.all_day,
    start,
    end,
    occurrence,
    calendar,
  }
}

export function buildItems({
  occurrences,
  calendars,
}: {
  occurrences: Occurrence[]
  calendars: CalendarEntry[]
}): CalendarItem[] {
  const byId = new Map(calendars.map(calendar => [calendar.id, calendar]))
  const items: CalendarItem[] = []
  for (const occurrence of occurrences) {
    const calendar = byId.get(occurrence.calendar_id)
    if (calendar && !calendar.visible) continue
    items.push(eventItem(occurrence, calendar))
  }
  return items
}

/** Bars across the day row: all-day items, and timed ones lasting a day or more. */
export function isSpanItem(item: CalendarItem): boolean {
  return item.allDay || item.end.getTime() - item.start.getTime() >= MINUTES_PER_DAY * 60_000
}

/** The local days an item touches, as [first, last] inclusive keys. */
export function itemDays(item: CalendarItem): [DateKey, DateKey] {
  const first = dateKey(item.start)
  if (item.allDay) return [first, dateKey(addDays(item.end, -1))]
  // A timed item ending exactly at midnight does not touch the next day.
  const lastMoment = new Date(Math.max(item.start.getTime(), item.end.getTime() - 1))
  return [first, dateKey(lastMoment)]
}

export function touchesDay(item: CalendarItem, day: DateKey): boolean {
  const [first, last] = itemDays(item)
  return first <= day && day <= last
}

/** The part of a timed item inside one day, in wall-clock minutes since its midnight. */
export function minutesOnDay(item: CalendarItem, day: DateKey): { start: number; end: number } {
  const midnight = fromDateKey(day)
  const next = addDays(midnight, 1)
  // Wall-clock, not elapsed: on a DST day 09:00 still sits on the 9 o'clock line.
  const start = item.start <= midnight ? 0 : minutesIntoDay(item.start)
  const end = item.end >= next ? MINUTES_PER_DAY : minutesIntoDay(item.end)
  return { start, end: Math.max(end, start) }
}

/** Order inside a day list: spans first, then by start. */
export function compareItems(a: CalendarItem, b: CalendarItem): number {
  const spanA = isSpanItem(a) ? 0 : 1
  const spanB = isSpanItem(b) ? 0 : 1
  return (
    spanA - spanB ||
    (spanA === 0 ? 0 : 0) ||
    a.start.getTime() - b.start.getTime() ||
    b.end.getTime() - a.end.getTime() ||
    a.title.localeCompare(b.title)
  )
}

/** Days from `from` to an item's first day; negative when it starts earlier. */
export function dayOffset(from: DateKey, item: CalendarItem): number {
  return daysBetween(from, itemDays(item)[0])
}
