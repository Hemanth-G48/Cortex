// CalendarRuntime — Cortex step 4C (deadline reminders).
//
// Checks every 30 seconds while a Cortex tab is open and, for each due
// item the engine says is owed a reminder (09:00 on its due date, not
// completed, not fired before), shows an in-app message and a browser
// notification — once per reminder. "Fired" persists in localStorage,
// so reloading never re-fires. With no tab open nothing fires: this
// component IS the open tab (the calendar's sidebar states that limit).
//
// Due work comes from the existing Cortex endpoints through the app's
// request cache: open tasks (GET /tasks), incomplete assignments and exams
// (GET /assignments, GET /exams). They use the same cache keys as the Tasks,
// Assignments and Exams pages, so a page and this runtime never fetch the same
// list twice, and polling pauses while the tab is hidden. A failed refresh is
// silent (a backend hiccup must not spam the owner); the next tick retries.

'use client'

import { useEffect, useState } from 'react'
import { useRequest } from '../../../data/useRequest'
import { useToast } from '../../../hooks/useToast'
import { endpoints } from '../../../services/api'
import { checkReminders, type DueWorkItem } from './engine'

const CHECK_INTERVAL_MS = 30_000
// Lists are refetched every 2 minutes (shell request budget, CR-C2-3); the clock check above stays local at 30 s.
const REFETCH_MS = 120_000

function browserNotify(title: string, body: string): void {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    new Notification(title, { body })
  } catch {
    /* notifications unavailable */
  }
}

/** Mounted once in the app shell. Renders nothing: reminders appear as design toasts. */
export function CalendarRuntime() {
  const { toast } = useToast()
  // staleTime: a page that mounts a moment later (Calendar, Tasks) reuses the list instead of refetching it.
  const opts = { pollMs: REFETCH_MS, staleTime: 15_000 }
  const tasks = useRequest(['tasks'], () => endpoints.tasks.list(), opts)
  const assignments = useRequest(['assignments'], () => endpoints.assignments.list(), opts)
  const exams = useRequest(['exams'], () => endpoints.exams.list(), opts)

  // The lists only change when polled; the clock reaching 09:00 must also trigger a check.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setTick(n => n + 1)
    }, CHECK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const work: DueWorkItem[] = []
    for (const t of tasks.data ?? []) {
      if (t.due_date) work.push({ kind: 'task', id: t.id, title: t.title, dueDate: t.due_date, done: t.status === 'Completed' })
    }
    for (const a of assignments.data ?? []) {
      const due = (a as { due_date?: string | null }).due_date
      if (due) work.push({ kind: 'assignment', id: a.id, title: a.title, dueDate: due, done: (a as { status?: string }).status === 'Completed' })
    }
    for (const e of exams.data ?? []) {
      if (e.date) work.push({ kind: 'exam', id: e.id, title: e.title, dueDate: e.date, done: (e as { status?: string }).status === 'Completed' })
    }
    for (const item of checkReminders(work, new Date())) {
      toast(`Deadline today: ${item.title} is due today (${item.kind}).`, 'warning', { duration: 0 })
      browserNotify('Deadline today', `${item.title} is due today.`)
    }
  }, [tasks.data, assignments.data, exams.data, tick, toast])

  return null
}
