// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/CalendarPage.tsx @ 1961fbe
// Modified for Cortex: removed PageHeader/PageBar chrome, workspace scope, the
// task board (cards), workspace layers (reviews/automations/footprints) and the
// notification permission state; views and model logic are upstream. Data comes
// from the Cortex calendar-store routes (/api/calendar) through the app's request
// cache (data/useRequest) and mutations (data/useMutation: success and error toasts,
// Undo on delete). The page header, dialogs and controls are the design system's:
// the title and "New event" live in the hub's Page header, event details open in a
// Drawer, the editor in a Dialog, deletes in a ConfirmDialog. Cortex tasks dragged
// onto the grid, or scheduled with the task strip's dialog, become task-linked blocks;
// deadline reminders (CalendarRuntime, app shell) check every 30s while a tab is open.

'use client'

import { browserStorage } from '../shared/storage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Dialog, EmptyState, ErrorState, IconButton, Popover, SearchInput, Skeleton, TabPanel, Tabs, useConfirm, useToast } from '../../../design/ui'
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from '../../../design/icons'
import { PanelLeft } from 'lucide-react'
import { usePageActions } from '../../../app/pageContext'
import { useRequest } from '../../../data/useRequest'
import { ApiError } from '../../../data/errors'
import { useMutation } from '../../../data/useMutation'
import { useTranslation } from '../shared/useTranslation'
import * as api from '../transport/api'
import { exportIcs } from '../transport/export'
import { CALENDAR_KEY, useCalendars, useOccurrences } from '../store/calendar-store'
import {
  addDays,
  addMonths,
  atMinutes,
  browserTimeZone,
  dateKey,
  formatDate,
  fromDateKey,
  monthWeeks,
  startOfDay,
  startOfWeek,
  weekStartsOn,
} from '../model/dates'
import { blankDraft, draftChanges, draftFromOccurrence, draftToInput, type EventDraft } from '../model/draft'
import { buildItems, type CalendarItem, type EventItem } from '../model/items'
import type { Anchor } from './AnchoredPopover'
import { CalendarRail } from './CalendarRail'
import { MonthYearPicker } from './MiniMonth'
import { TimeGrid, type GridDraft } from './TimeGrid'
import { MonthView } from './MonthView'
import { AgendaView, SearchResults } from './AgendaView'
import { DayList, EventDetails } from './ItemDetails'
import { ItemChip } from './ItemChip'
import { EventEditor, ScopeSelect } from './EventEditor'
import { TaskStrip } from './TaskStrip'
import { TaskCreateModal } from '../../../components/vault/TaskCreateModal'
import { endpoints } from '../../../services/api'
import type { DraggedTask } from '../taskDrag'
import './calendar.css'

type View = 'day' | 'week' | 'month' | 'agenda'
const VIEWS: { id: View; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'agenda', label: 'Agenda' },
]
type Panel =
  | { kind: 'detail'; item: CalendarItem }
  | { kind: 'edit'; draft: EventDraft; original?: EventItem }
  | { kind: 'delete'; item: EventItem }
  | { kind: 'move'; item: EventItem; start: Date; end: Date }
  | { kind: 'daylist'; day: Date; items: CalendarItem[] }
const unusedAnchor: Anchor = { top: 0, bottom: 0, left: 0, right: 0 }

function CalendarSkeleton() {
  return (
    <div className="dt-cal-skeleton" aria-hidden="true">
      <Skeleton height="1.5rem" width="30%" />
      <Skeleton height="100%" />
    </div>
  )
}

export default function CalendarPage() {
  const { t, i18n } = useTranslation()
  const ask = useConfirm()
  const calendarsRequest = useCalendars()
  const calendars = calendarsRequest.data
  const [cursor, setCursor] = useState(() => new Date())
  const [view, setView] = useState<View>('month')
  const [now, setNow] = useState(() => new Date())
  const [rail, setRail] = useState(true)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [scope, setScope] = useState<api.EditScope>('this')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<api.SearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [searchNonce, setSearchNonce] = useState(0)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const weekStart = weekStartsOn(i18n.language)
  const weeks = useMemo(() => monthWeeks(cursor, weekStart), [cursor, weekStart])
  const first =
    view === 'month' ? weeks[0][0] : view === 'week' ? startOfWeek(cursor, weekStart) : startOfDay(cursor)
  const length = view === 'month' ? weeks.length * 7 : view === 'week' ? 7 : view === 'agenda' ? 30 : 1
  const last = addDays(first, length)
  const range = { start: first.toISOString(), end: last.toISOString(), tz: browserTimeZone() }
  const occurrences = useOccurrences(range)
  const entries = useMemo(() => calendars ?? [], [calendars])
  const items = buildItems({ occurrences: occurrences.data ?? [], calendars: entries })
  const days = Array.from({ length: view === 'day' ? 1 : 7 }, (_, i) => addDays(first, i))

  // Open tasks to block time for. Same cache key as the Tasks page and the deadline reminders.
  const tasks = useRequest(['tasks'], () => endpoints.tasks.list(), { staleTime: 15_000 })
  const openTasks = useMemo(
    () =>
      (tasks.data ?? [])
        .filter(task => task.status !== 'Completed')
        .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))
        .map(task => ({ id: task.id, title: task.title, due_date: task.due_date })),
    [tasks.data],
  )
  // Projects only for the "New task" dialog.
  const projects = useRequest(['projects'], () => endpoints.projects.list(), { enabled: newTaskOpen })

  // ---- mutations: one invalidation of the calendar cache, toast on success and failure ----
  const refetchCalendar = { invalidate: [[...CALENDAR_KEY]] }
  const saveEvent = useMutation(
    (v: { draft: EventDraft; scope: api.EditScope; original?: EventItem }) =>
      v.original
        ? api.updateEvent(
            v.original.occurrence.event_id,
            draftChanges(draftFromOccurrence(v.original.occurrence), v.draft),
            { scope: v.scope, occurrence: v.original.occurrence.occurrence },
          )
        : api.createEvent(draftToInput(v.draft)),
    { ...refetchCalendar, success: (_r, v) => (v.original ? 'Event updated' : 'Event created'), error: "Couldn't save the event" },
  )
  const moveEvent = useMutation(
    (v: { item: EventItem; start: Date; end: Date; scope?: api.EditScope }) =>
      api.updateEvent(
        v.item.occurrence.event_id,
        {
          start: v.item.allDay ? dateKey(v.start) : v.start.toISOString(),
          end: v.item.allDay ? dateKey(v.end) : v.end.toISOString(),
        },
        { scope: v.scope ?? 'all', occurrence: v.item.occurrence.occurrence },
      ),
    { ...refetchCalendar, success: 'Event moved', error: "Couldn't move the event" },
  )
  const removeEvent = useMutation(
    (v: { item: EventItem; scope: api.EditScope }) =>
      api.deleteEvent(v.item.occurrence.event_id, { scope: v.scope, occurrence: v.item.occurrence.occurrence }),
    {
      ...refetchCalendar,
      success: 'Event deleted',
      error: "Couldn't delete the event",
      undo: result => api.restoreEvent(result.undo_token),
    },
  )
  const updateCalendar = useMutation(
    (v: { id: string; changes: Parameters<typeof api.updateCalendar>[1] }) => api.updateCalendar(v.id, v.changes),
    { ...refetchCalendar, error: "Couldn't update the calendar" },
  )
  const createCalendar = useMutation((v: { name: string; color: string }) => api.createCalendar(v), {
    ...refetchCalendar,
    success: 'Calendar created',
    error: "Couldn't create the calendar",
  })
  const deleteCalendar = useMutation((id: string) => api.deleteCalendar(id), {
    ...refetchCalendar,
    success: 'Calendar deleted',
    error: "Couldn't delete the calendar",
  })
  const blockTask = useMutation(
    (v: { task: DraggedTask; slot: { start: Date; end: Date } }) =>
      api.createEvent({
        title: v.task.title,
        all_day: false,
        start: v.slot.start.toISOString(),
        end: v.slot.end.toISOString(),
        tzid: browserTimeZone(),
        task_id: String(v.task.id),
      }),
    {
      ...refetchCalendar,
      // Every drop makes one block: dropping the same task again makes a second one, so say so.
      success: (_r, v) => `Blocked “${v.task.title}”. Each drop or Schedule makes one more block.`,
      error: "Couldn't block time for the task",
    },
  )
  const busy = [saveEvent, moveEvent, removeEvent, updateCalendar, createCalendar, deleteCalendar, blockTask].some(m => m.isPending)

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    try {
      const prefs = JSON.parse(browserStorage.readRaw('local', 'cortex.calendar.preferences') ?? 'null')
      if (prefs) {
        if (['day', 'week', 'month', 'agenda'].includes(prefs.view)) setView(prefs.view)
        if (typeof prefs.rail === 'boolean') setRail(prefs.rail)
      }
    } catch {
      /* unreadable preferences: keep the defaults */
    }
    // A narrow window starts with the sidebar closed so the grid keeps its room.
    if (window.matchMedia?.('(max-width: 1100px)').matches) setRail(false)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    browserStorage.writeRaw('local', 'cortex.calendar.preferences', JSON.stringify({ view, rail }))
  }, [view, rail])

  useEffect(() => {
    if (!query.trim()) {
      setHits(null)
      setSearchError('')
      return
    }
    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      api
        .searchEvents(query.trim(), controller.signal)
        .then(r => {
          if (controller.signal.aborted) return
          setHits(r.events)
          setSearchError('')
          setSearching(false)
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearching(false)
            setSearchError(t('Could not search the calendar.'))
          }
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, searchNonce, t])
  useEffect(() => {
    setScope('this')
  }, [panel?.kind])

  const close = () => {
    if (!busy) setPanel(null)
  }
  const create = (grid: GridDraft, _anchor: Anchor = unusedAnchor) => {
    setPanel({
      kind: 'edit',
      draft: blankDraft(grid.start, grid.end, grid.allDay, entries.find(c => c.is_default)?.id ?? null),
    })
  }
  const newEvent = useCallback(() => {
    const start = atMinutes(cursor, now.getHours() * 60 + 60)
    create({ start, end: new Date(start.getTime() + 3600_000), allDay: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- create only reads `entries`
  }, [cursor, now, entries])
  const navigate = (direction: number) => {
    setPanel(null)
    setCursor(
      view === 'month'
        ? addMonths(cursor, direction)
        : addDays(cursor, direction * (view === 'week' ? 7 : view === 'agenda' ? 30 : 1)),
    )
  }

  usePageActions(
    <>
      <Button variant="secondary" leadingIcon={<Plus size={16} aria-hidden />} onClick={() => setNewTaskOpen(true)}>
        {t('New task')}
      </Button>
      <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden />} disabled={!calendars} onClick={newEvent}>
        {t('New event')}
      </Button>
    </>,
  )

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        panel ||
        newTaskOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]') ||
        (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]')
      )
        return
      const k = e.key.toLowerCase()
      if (k === 't') {
        setCursor(new Date())
        e.preventDefault()
      } else if (k === 'c') {
        if (calendars) newEvent()
        e.preventDefault()
      } else if (k === '/') {
        searchRef.current?.focus()
        e.preventDefault()
      } else if (k === 'arrowleft') {
        navigate(-1)
        e.preventDefault()
      } else if (k === 'arrowright') {
        navigate(1)
        e.preventDefault()
      } else if (['d', 'w', 'm', 'a'].includes(k)) {
        setView(({ d: 'day', w: 'week', m: 'month', a: 'agenda' } as Record<string, View>)[k])
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const { toast } = useToast()
  const downloadIcs = async (calendarId?: string) => {
    try {
      await exportIcs(calendarId)
    } catch (e) {
      const detail = e instanceof ApiError ? e.userMessage : ''
      toast(`${t('Could not export the calendar.')}${detail ? ` ${detail}` : ''}`, 'error')
    }
  }

  const openItem = (item: CalendarItem, _anchor?: Anchor) => setPanel({ kind: 'detail', item })
  const openDay = (day: Date) => {
    setCursor(day)
    setView('day')
    setQuery('')
    setPanel(null)
  }
  const move = (item: EventItem, start: Date, end: Date) => {
    if (item.occurrence.recurring) setPanel({ kind: 'move', item, start, end })
    else void moveEvent.mutate({ item, start, end })
  }
  const deleteItem = async (item: EventItem) => {
    if (item.occurrence.recurring) {
      setPanel({ kind: 'delete', item })
      return
    }
    setPanel(null)
    const ok = await ask({
      title: t('Delete event?'),
      message: `“${item.title || t('(No title)')}” will be removed from your calendar. You can undo this right after.`,
      confirmLabel: t('Delete event'),
      tone: 'danger',
    })
    if (ok) void removeEvent.mutate({ item, scope: 'all' })
  }
  const deleteCalendarEntry = async (calendar: api.CalendarEntry) => {
    const ok = await ask({
      title: t('Delete calendar and its events?'),
      message: `“${calendar.name || t('My calendar')}” and every event in it will be deleted. This cannot be undone.`,
      confirmLabel: t('Delete calendar'),
      tone: 'danger',
    })
    if (ok) void deleteCalendar.mutate(calendar.id)
  }
  const blockTaskAt = async (task: DraggedTask, slot: { start: Date; end: Date }) => {
    const res = await blockTask.mutate({ task, slot })
    return res.ok
  }

  const shared = {
    items,
    now,
    selectedKey: panel?.kind === 'detail' ? panel.item.key : null,
    onOpenItem: openItem,
    onOpenDay: openDay,
  }
  const editing = panel?.kind === 'edit' ? panel : null
  const gridProps = {
    ...shared,
    draft: editing ? { start: editing.draft.start, end: editing.draft.end, allDay: editing.draft.allDay } : null,
    onCreate: create,
    onReschedule: move,
    onTaskDrop: (task: DraggedTask, slot: { start: Date; end: Date }) => void blockTaskAt(task, slot),
  }
  const heading = formatDate(cursor, i18n.language, {
    year: 'numeric',
    month: 'long',
    ...(view === 'day' ? { day: 'numeric' } : {}),
  })

  const loadError = calendarsRequest.error ?? occurrences.error
  const loading = !loadError && (!calendars || (occurrences.data === undefined && occurrences.status === 'loading'))
  const retry = () => {
    calendarsRequest.reload()
    occurrences.reload()
  }
  const empty = !loading && !loadError && items.length === 0 && !query.trim()

  const body = query.trim() ? (
    searchError ? (
      <ErrorState compact title={searchError} onRetry={() => setSearchNonce(n => n + 1)} />
    ) : (
      <SearchResults
        query={query}
        hits={hits}
        loading={searching}
        calendars={entries}
        onPick={hit => {
          const start = hit.all_day ? fromDateKey(hit.next_start ?? hit.start) : new Date(hit.next_start ?? hit.start)
          openDay(start)
        }}
      />
    )
  ) : view === 'month' ? (
    <MonthView
      {...gridProps}
      weeks={weeks}
      month={cursor.getMonth()}
      onShowMore={(day, dayItems) => setPanel({ kind: 'daylist', day, items: dayItems })}
    />
  ) : view === 'agenda' ? (
    <AgendaView {...shared} from={first} days={30} />
  ) : (
    <>
      <TaskStrip tasks={openTasks} day={cursor} busy={blockTask.isPending} onSchedule={blockTaskAt} />
      <TimeGrid {...gridProps} days={days} />
    </>
  )

  return (
    <section className="dt-calendar" aria-label={t('Calendar')} aria-busy={busy || loading}>
      <div className="dt-cal-toolbar">
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={t('Calendar sidebar')}
          aria-pressed={rail}
          onClick={() => setRail(!rail)}
        >
          <PanelLeft size={16} aria-hidden />
        </IconButton>
        <Button size="sm" variant="secondary" onClick={() => { setCursor(new Date()); setQuery('') }}>
          {t('Today')}
        </Button>
        <div className="dt-cal-step">
          <IconButton variant="ghost" size="sm" aria-label={t('Previous')} onClick={() => navigate(-1)}>
            <ChevronLeft size={16} aria-hidden />
          </IconButton>
          <IconButton variant="ghost" size="sm" aria-label={t('Next')} onClick={() => navigate(1)}>
            <ChevronRight size={16} aria-hidden />
          </IconButton>
        </div>
        <Popover
          label={t('Jump to month')}
          placement="bottom-start"
          trigger={props => (
            <Button size="sm" variant="ghost" className="dt-cal-heading" trailingIcon={<ChevronDown size={14} aria-hidden />} {...props}>
              {heading}
            </Button>
          )}
        >
          {({ close: closePicker }) => (
            <div className="dt-cal-ym-popover">
              <MonthYearPicker
                activeYear={cursor.getFullYear()}
                activeMonth={cursor.getMonth()}
                today={now}
                locale={i18n.language}
                onSelect={(year, month) => {
                  const lastDay = new Date(year, month + 1, 0).getDate()
                  setCursor(new Date(year, month, Math.min(cursor.getDate(), lastDay)))
                  setQuery('')
                  closePicker()
                }}
              />
            </div>
          )}
        </Popover>
        <div className="dt-cal-toolbar-end">
          <SearchInput
            ref={searchRef}
            size="sm"
            className="dt-cal-search"
            aria-label={t('Search calendar')}
            placeholder={`${t('Search events…')}  /`}
            maxLength={200}
            value={query}
            onValueChange={setQuery}
          />
          <Tabs
            label={t('Calendar view')}
            className="dt-cal-views"
            items={VIEWS.map(v => ({ id: v.id, label: t(v.label) }))}
            value={view}
            onChange={id => {
              setView(id as View)
              setPanel(null)
            }}
          >
            <TabPanel id={view} className="dt-cal-viewpanel">
              {null}
            </TabPanel>
          </Tabs>
        </div>
      </div>

      <div className="dt-cal-workspace">
        {rail && calendars && (
          <CalendarRail
            cursor={cursor}
            range={[dateKey(first), dateKey(last)]}
            weekStart={weekStart}
            now={now}
            onPick={openDay}
            calendars={entries}
            footer={<p className="dt-cal-note">{t('Deadline reminders fire at 09:00 on the due date, only while a Cortex tab is open.')}</p>}
            onUpdateCalendar={(c, changes) => void updateCalendar.mutate({ id: c.id, changes })}
            onCreateCalendar={(name, color) => void createCalendar.mutate({ name, color })}
            onDeleteCalendar={calendar => void deleteCalendarEntry(calendar)}
            onExportCalendar={calendar => void downloadIcs(calendar.id)}
            onExportAll={() => void downloadIcs()}
          />
        )}
        <div className="dt-cal-main">
          {loadError ? (
            <ErrorState title={t('Could not load calendar.')} message={loadError.userMessage} onRetry={retry} retrying={calendarsRequest.isFetching || occurrences.isFetching} />
          ) : loading ? (
            <CalendarSkeleton />
          ) : (
            <>
              {empty && (
                <div className="dt-cal-empty-note" role="status">
                  <EmptyState
                    compact
                    title={t('Nothing scheduled in this range')}
                    description={t('Press C or use New event. Drag a task onto the grid to block time for it.')}
                    action={
                      <Button size="sm" variant="primary" leadingIcon={<Plus size={14} aria-hidden />} onClick={newEvent}>
                        {t('New event')}
                      </Button>
                    }
                  />
                </div>
              )}
              {body}
            </>
          )}
        </div>
      </div>

      {panel?.kind === 'detail' && panel.item.kind === 'event' && (
        <EventDetails
          item={panel.item}
          calendars={entries}
          busy={busy}
          onClose={close}
          onEdit={() => {
            if (panel.item.kind === 'event')
              setPanel({ kind: 'edit', draft: draftFromOccurrence(panel.item.occurrence), original: panel.item })
          }}
          onDuplicate={() => {
            if (panel.item.kind === 'event')
              setPanel({ kind: 'edit', draft: { ...draftFromOccurrence(panel.item.occurrence), rrule: null } })
          }}
          onDelete={() => {
            if (panel.item.kind === 'event') void deleteItem(panel.item)
          }}
        />
      )}
      {panel?.kind === 'daylist' && (
        <DayList
          day={panel.day}
          items={panel.items}
          onOpen={item => setPanel({ kind: 'detail', item })}
          onClose={close}
          renderChip={(item, onClick) => (
            <ItemChip item={item} variant={item.allDay ? 'span' : 'line'} onClick={() => onClick(undefined as unknown as HTMLElement)} />
          )}
        />
      )}
      {panel?.kind === 'edit' && (
        <EventEditor
          initial={panel.draft}
          calendars={entries}
          recurring={!!panel.original?.occurrence.recurring}
          editing={!!panel.original}
          busy={saveEvent.isPending}
          error={saveEvent.error?.userMessage ?? ''}
          onClose={() => {
            saveEvent.reset()
            close()
          }}
          onSave={(draft, chosen) => {
            void saveEvent.mutate({ draft, scope: chosen, original: panel.original }).then(res => {
              if (res.ok) setPanel(null)
            })
          }}
        />
      )}
      {(panel?.kind === 'delete' || panel?.kind === 'move') && (
        <Dialog
          open
          size="sm"
          title={t(panel.kind === 'move' ? 'Reschedule event' : 'Delete event?')}
          description={t(
            panel.kind === 'move'
              ? 'This event repeats. Choose which events the new time applies to.'
              : 'This event repeats. Choose which events to delete. You can undo right after.',
          )}
          busy={busy}
          onClose={close}
          footer={
            <>
              <Button variant="secondary" onClick={close} disabled={busy}>
                {t('Cancel')}
              </Button>
              <Button
                variant={panel.kind === 'delete' ? 'danger' : 'primary'}
                loading={busy}
                onClick={() => {
                  const run =
                    panel.kind === 'move'
                      ? moveEvent.mutate({ item: panel.item, start: panel.start, end: panel.end, scope })
                      : removeEvent.mutate({ item: panel.item, scope })
                  void run.then(res => {
                    if (res.ok) setPanel(null)
                  })
                }}
              >
                {t(panel.kind === 'move' ? 'Save' : 'Delete')}
              </Button>
            </>
          }
        >
          <ScopeSelect scope={scope} onChange={setScope} />
        </Dialog>
      )}
      {newTaskOpen && (
        <TaskCreateModal
          projects={projects.data ?? []}
          task={null}
          onClose={() => setNewTaskOpen(false)}
          onSaved={() => setNewTaskOpen(false)}
        />
      )}
    </section>
  )
}
