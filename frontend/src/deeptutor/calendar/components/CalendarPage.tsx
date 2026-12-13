// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/CalendarPage.tsx @ 1961fbe
// Modified for Cortex: removed PageHeader/PageBar chrome, workspace
// scope, the task board (cards), workspace layers
// (reviews/automations/footprints) and the notification permission
// state; toolbar/search/views/popovers are upstream. Data comes from
// the Cortex calendar-store routes (/api/calendar), not the old
// /api/calendar/events Google-sync mock. Cortex tasks dragged onto
// the grid become task-linked blocks (step 4B, onTaskDrop); deadline
// reminders (CalendarRuntime, app shell) check every 30s while a tab
// is open.

'use client'

import { browserStorage } from '../shared/storage'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, PanelLeft, Plus, Search, X } from 'lucide-react'
import { useTranslation } from '../shared/useTranslation'
import HeaderActionButton from '../shared/HeaderActionButton'
import * as api from '../transport/api'
import { exportIcs } from '../transport/export'
import {
  noteCalendarRevision,
  refreshCalendars,
  startCalendarSync,
  useCalendars,
  useOccurrences,
} from '../store/calendar-store'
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
import {
  blankDraft,
  draftChanges,
  draftFromOccurrence,
  draftToInput,
  type EventDraft,
} from '../model/draft'
import { buildItems, type CalendarItem, type EventItem } from '../model/items'
import { AnchoredPopover, anchorOf, type Anchor } from './AnchoredPopover'
import { CalendarRail } from './CalendarRail'
import { MonthYearPicker } from './MiniMonth'
import { TimeGrid, type GridDraft } from './TimeGrid'
import { MonthView } from './MonthView'
import { AgendaView, SearchResults } from './AgendaView'
import { DayList, EventDetails } from './ItemDetails'
import { ItemChip } from './ItemChip'
import { EventEditor, ScopeSelect } from './EventEditor'
import { setTaskDragData, type DraggedTask } from '../taskDrag'
import { endpoints } from '../../../services/api'
import './calendar.css'

type View = 'day' | 'week' | 'month' | 'agenda'
type Panel = { anchor: Anchor } & (
  | { kind: 'detail'; item: CalendarItem }
  | { kind: 'edit'; draft: EventDraft; original?: EventItem }
  | { kind: 'delete'; item: EventItem }
  | { kind: 'calendar-delete'; calendar: api.CalendarEntry }
  | { kind: 'move'; item: EventItem; start: Date; end: Date }
  | { kind: 'jump' }
  | { kind: 'daylist'; day: Date; items: CalendarItem[] }
)
const center: Anchor = { top: 110, bottom: 140, left: 280, right: 280 }

export default function CalendarPage() {
  const { t, i18n } = useTranslation()
  const { calendars, error: calendarError } = useCalendars()
  const [cursor, setCursor] = useState(() => new Date())
  const [view, setView] = useState<View>('month')
  const [now, setNow] = useState(() => new Date())
  const [rail, setRail] = useState(true)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [scope, setScope] = useState<api.EditScope>('this')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [undo, setUndo] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<api.SearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  // Step 4B: open tasks offered as draggable chips above the time grid.
  const [openTasks, setOpenTasks] = useState<DraggedTask[]>([])
  const [taskNotice, setTaskNotice] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const weekStart = weekStartsOn(i18n.language)
  const weeks = useMemo(() => monthWeeks(cursor, weekStart), [cursor, weekStart])
  const first =
    view === 'month'
      ? weeks[0][0]
      : view === 'week'
        ? startOfWeek(cursor, weekStart)
        : startOfDay(cursor)
  const length =
    view === 'month' ? weeks.length * 7 : view === 'week' ? 7 : view === 'agenda' ? 30 : 1
  const last = addDays(first, length)
  const range = { start: first.toISOString(), end: last.toISOString(), tz: browserTimeZone() }
  const occurrences = useOccurrences(range)
  const entries = calendars ?? []
  const items = buildItems({
    occurrences: occurrences.occurrences ?? [],
    calendars: entries,
  })
  const days = Array.from({ length: view === 'day' ? 1 : 7 }, (_, i) => addDays(first, i))
  useEffect(() => startCalendarSync(), [])
  useEffect(() => {
    const media = window.matchMedia('(max-width: 700px)')
    const update = () => setRail(!media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    try {
      const prefs = JSON.parse(browserStorage.readRaw('local', 'cortex.calendar.preferences') ?? 'null')
      if (prefs) {
        if (['day', 'week', 'month', 'agenda'].includes(prefs.view)) setView(prefs.view)
      }
    } catch {}
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    browserStorage.writeRaw('local', 'cortex.calendar.preferences', JSON.stringify({ view }))
  }, [view])
  // Step 4B: open tasks to drag onto the grid (best-effort; a backend
  // hiccup just leaves the strip empty).
  useEffect(() => {
    let cancelled = false
    endpoints.tasks
      .list()
      .then(tasks => {
        if (cancelled) return
        setOpenTasks(
          (tasks ?? [])
            .filter(task => task.status !== 'Completed')
            .map(task => ({ id: task.id, title: task.title })),
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  useEffect(() => {
    if (!query.trim()) {
      setHits(null)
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
          setSearching(false)
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearching(false)
            setError(t('Could not load calendar.'))
          }
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, t])
  useEffect(() => {
    setError('')
    setScope('this')
  }, [panel?.kind])
  const close = () => {
    if (!lock.current) setPanel(null)
  }
  const create = (grid: GridDraft, anchor: Anchor = center) => {
    setError('')
    setPanel({
      kind: 'edit',
      anchor,
      draft: blankDraft(
        grid.start,
        grid.end,
        grid.allDay,
        entries.find(c => c.is_default)?.id ?? null
      ),
    })
  }
  const newEvent = (anchor?: Anchor) => {
    const start = atMinutes(cursor, now.getHours() * 60 + 60)
    create({ start, end: new Date(start.getTime() + 3600_000), allDay: false }, anchor)
  }
  const navigate = (direction: number) => {
    setPanel(null)
    setCursor(
      view === 'month'
        ? addMonths(cursor, direction)
        : addDays(cursor, direction * (view === 'week' ? 7 : view === 'agenda' ? 30 : 1))
    )
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        panel ||
        (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]')
      )
        return
      const k = e.key.toLowerCase()
      if (k === 't') {
        setCursor(new Date())
        e.preventDefault()
      } else if (k === 'c') {
        newEvent()
        e.preventDefault()
      } else if (k === '/') {
        setSearchOpen(true)
        requestAnimationFrame(() => searchRef.current?.focus())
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
  async function act(
    operation: () => Promise<{ revision?: number; undo_token?: string } | unknown>,
    done?: () => void
  ) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const response = (await operation()) as { revision?: number; undo_token?: string }
      if (response?.revision !== undefined) noteCalendarRevision(response.revision)
      if (response?.undo_token) setUndo(response.undo_token)
      done?.()
    } catch (e) {
      setError(
        e instanceof api.CalendarRequestError && e.detail
          ? e.detail
          : t('Could not save calendar changes.')
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const openItem = (item: CalendarItem, anchor: Anchor) =>
    setPanel({ kind: 'detail', item, anchor })
  const openDay = (day: Date) => {
    setCursor(day)
    setView('day')
    setQuery('')
    setPanel(null)
  }
  const move = (item: EventItem, start: Date, end: Date) => {
    if (item.occurrence.recurring) setPanel({ kind: 'move', item, start, end, anchor: center })
    else
      void act(() =>
        api.updateEvent(item.occurrence.event_id, {
          start: item.allDay ? dateKey(start) : start.toISOString(),
          end: item.allDay ? dateKey(end) : end.toISOString(),
        })
      )
  }
  const downloadIcs = async (calendarId?: string) => {
    setError('')
    try {
      await exportIcs(calendarId)
    } catch (e) {
      setError(
        e instanceof api.CalendarRequestError && e.detail
          ? e.detail
          : t('Could not export the calendar.')
      )
    }
  }
  // Step 4B: a task dropped on the grid becomes one calendar event with
  // task_id set (duration from the grid's default block length). Every
  // drop creates a block — dropping the same task again makes a second
  // block; the notice says so. Ticking the Today-plan block off still
  // completes the task (Phase 0 rule, unchanged); the dragged block is
  // the calendar-side link.
  const createTaskBlock = (task: DraggedTask, slot: { start: Date; end: Date }) => {
    void act(
      () =>
        api.createEvent({
          title: task.title,
          all_day: false,
          start: slot.start.toISOString(),
          end: slot.end.toISOString(),
          tzid: browserTimeZone(),
          task_id: String(task.id),
        }),
      () =>
        setTaskNotice(
          `Blocked “${task.title}”. Drag it again to make a second block — each drop creates one.`,
        ),
    )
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
    draft: editing
      ? { start: editing.draft.start, end: editing.draft.end, allDay: editing.draft.allDay }
      : null,
    onCreate: create,
    onReschedule: move,
    onTaskDrop: createTaskBlock,
  }
  const heading = formatDate(cursor, i18n.language, {
    year: 'numeric',
    month: 'long',
    ...(view === 'day' ? { day: 'numeric' } : {}),
  })
  const lead = (
    <>
      <HeaderActionButton icon={PanelLeft} label={t('Calendar sidebar')} active={rail} onClick={() => setRail(!rail)} />
      <button
        className="dt-cal-today"
        onClick={() => {
          setCursor(new Date())
          setQuery('')
        }}
      >
        {t('Today')}
      </button>
      <div className="dt-cal-step">
        <HeaderActionButton icon={ChevronLeft} label={t('Previous')} onClick={() => navigate(-1)} />
        <HeaderActionButton icon={ChevronRight} label={t('Next')} onClick={() => navigate(1)} />
      </div>
      <h2>
        <button
          type="button"
          className="dt-cal-heading-button"
          data-calendar-keep-popover
          aria-expanded={panel?.kind === 'jump'}
          onClick={event =>
            setPanel(prev =>
              prev?.kind === 'jump'
                ? null
                : { kind: 'jump', anchor: anchorOf(event.currentTarget) ?? center }
            )
          }
        >
          <span>{heading}</span>
          <ChevronDown size={15} strokeWidth={1.8} aria-hidden />
        </button>
      </h2>
    </>
  )
  const tools = (
    <>
      <div className={`dt-cal-search ${searchOpen || query ? 'is-open' : ''}`}>
        {searchOpen || query ? (
          <>
            <Search size={14} aria-hidden />
            <input
              ref={searchRef}
              autoFocus
              aria-label={t('Search calendar')}
              placeholder={t('Search events…')}
              value={query}
              maxLength={200}
              onChange={e => setQuery(e.target.value)}
              onBlur={() => {
                if (!query) setSearchOpen(false)
              }}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setQuery('')
                  setSearchOpen(false)
                }
              }}
            />
            {query && (
              <HeaderActionButton icon={X} label={t('Clear search')} onClick={() => {
                setQuery('')
                setSearchOpen(false)
              }} />
            )}
          </>
        ) : (
          <HeaderActionButton
            icon={Search}
            label={t('Search calendar')}
            title={`${t('Search calendar')}  /`}
            onClick={() => setSearchOpen(true)}
          />
        )}
      </div>
      <div className="dt-cal-views" role="tablist" aria-label={t('Calendar view')}>
        {(['day', 'week', 'month', 'agenda'] as const).map(v => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => {
              setView(v)
              setPanel(null)
            }}
          >
            {t({ day: 'Day', week: 'Week', month: 'Month', agenda: 'Agenda' }[v])}
          </button>
        ))}
      </div>
      <button
        className="dt-cal-primary dt-cal-new"
        disabled={!calendars}
        onClick={event => newEvent(anchorOf(event.currentTarget) ?? undefined)}
      >
        <Plus size={15} strokeWidth={2} />
        <span>{t('New event')}</span>
      </button>
    </>
  )
  return (
    <section className="dt-calendar" aria-label={t('Calendar')} aria-busy={busy}>
      <div className="dt-cal-toolbar">
        {lead}
        {tools}
      </div>
      {(calendarError || occurrences.error) && (
        <div role="alert" className="dt-cal-alert is-error">
          <span>{t('Could not load calendar.')}</span>
          <button
            onClick={() => {
              void refreshCalendars()
              occurrences.retry()
            }}
          >
            {t('Retry')}
          </button>
        </div>
      )}
      {error && !editing && (
        <div role="alert" className="dt-cal-alert is-error">
          <span>{error}</span>
        </div>
      )}
      {/* Step 4C limit, stated in the UI: deadline reminders (09:00 on
          the due date) only fire while a Cortex tab is open. */}
      <div
        role="note"
        style={{ fontSize: '0.68rem', color: 'var(--text-muted)', padding: '0.15rem 0.6rem 0.35rem' }}
      >
        Deadline reminders fire at 09:00 on the due date — only while a Cortex tab is open.
      </div>
      {undo && (
        <div role="status" className="dt-cal-alert">
          <span>{t('Event deleted')}</span>
          <button
            disabled={busy}
            onClick={() =>
              void act(
                () => api.restoreEvent(undo),
                () => setUndo(null)
              )
            }
          >
            {t('Undo')}
          </button>
          <button onClick={() => setUndo(null)}>{t('Dismiss')}</button>
        </div>
      )}
      <div className="dt-cal-workspace">
        {rail && (
          <CalendarRail
            cursor={cursor}
            range={[dateKey(first), dateKey(last)]}
            weekStart={weekStart}
            now={now}
            onPick={openDay}
            calendars={entries}
            onUpdateCalendar={(c, changes) => void act(() => api.updateCalendar(c.id, changes))}
            onCreateCalendar={(name, color) => void act(() => api.createCalendar({ name, color }))}
            onDeleteCalendar={calendar =>
              setPanel({ kind: 'calendar-delete', calendar, anchor: center })
            }
            onExportCalendar={calendar => void downloadIcs(calendar.id)}
            onExportAll={() => void downloadIcs()}
          />
        )}
        <main className="dt-cal-main">
          {query.trim() ? (
            <SearchResults
              query={query}
              hits={hits}
              loading={searching}
              calendars={entries}
              onPick={hit => {
                const start = hit.all_day
                  ? fromDateKey(hit.next_start ?? hit.start)
                  : new Date(hit.next_start ?? hit.start)
                openDay(start)
              }}
            />
          ) : view === 'month' ? (
            <MonthView
              {...gridProps}
              weeks={weeks}
              month={cursor.getMonth()}
              onShowMore={(day, dayItems, anchor) =>
                setPanel({ kind: 'daylist', day, items: dayItems, anchor })
              }
            />
          ) : view === 'agenda' ? (
            <AgendaView {...shared} from={first} days={30} />
          ) : (
            <>
              {/* Step 4B: drag an open task onto the grid to block time for
                  it. Each drop creates one task-linked event; dropping the
                  same task again makes a second block (no dedupe). */}
              {openTasks.length > 0 && (
                <div
                  className="dt-cal-task-strip"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', padding: '0.4rem 0.6rem', alignItems: 'center' }}
                >
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    Drag a task onto the grid:
                  </span>
                  {openTasks.map(task => (
                    <span
                      key={task.id}
                      draggable
                      onDragStart={event => setTaskDragData(event.dataTransfer, task)}
                      style={{
                        fontSize: '0.72rem',
                        padding: '0.2rem 0.55rem',
                        borderRadius: 999,
                        border: '1px solid var(--border)',
                        background: 'var(--card-bg, transparent)',
                        cursor: 'grab',
                        userSelect: 'none',
                      }}
                      title="Drag onto the calendar grid to block time"
                    >
                      {task.title}
                    </span>
                  ))}
                </div>
              )}
              {taskNotice && (
                <div role="status" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', padding: '0 0.6rem 0.3rem' }}>
                  {taskNotice}
                </div>
              )}
              <TimeGrid {...gridProps} days={days} />
            </>
          )}
        </main>
      </div>
      {panel && (
        <AnchoredPopover
          anchor={panel.anchor}
          onClose={close}
          width={panel.kind === 'edit' ? 410 : panel.kind === 'jump' ? 248 : 350}
          label={t(
            panel.kind === 'edit'
              ? 'Edit event'
              : panel.kind === 'jump'
                ? 'Calendar'
                : 'Calendar details'
          )}
        >
          {panel.kind === 'jump' ? (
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
                  setPanel(null)
                }}
              />
            </div>
          ) : panel.kind === 'edit' ? (
            <EventEditor
              initial={panel.draft}
              calendars={entries}
              recurring={!!panel.original?.occurrence.recurring}
              busy={busy}
              error={error}
              onClose={close}
              onSave={(draft, chosen) =>
                void act(
                  () =>
                    panel.original
                      ? api.updateEvent(
                          panel.original.occurrence.event_id,
                          draftChanges(draftFromOccurrence(panel.original.occurrence), draft),
                          { scope: chosen, occurrence: panel.original.occurrence.occurrence }
                        )
                      : api.createEvent(draftToInput(draft)),
                  () => setPanel(null)
                )
              }
            />
          ) : panel.kind === 'daylist' ? (
            <DayList
              day={panel.day}
              items={panel.items}
              onOpen={(item, element) =>
                setPanel({ kind: 'detail', item, anchor: anchorOf(element) ?? panel.anchor })
              }
              onClose={close}
              renderChip={(item, onClick) => (
                <ItemChip
                  item={item}
                  variant={item.allDay ? 'span' : 'line'}
                  onClick={() => onClick(undefined as unknown as HTMLElement)}
                />
              )}
            />
          ) : panel.kind === 'detail' ? (
            panel.item.kind === 'event' && (
              <EventDetails
                item={panel.item}
                calendars={entries}
                onClose={close}
                onEdit={() => {
                  if (panel.item.kind === 'event')
                    setPanel({
                      kind: 'edit',
                      draft: draftFromOccurrence(panel.item.occurrence),
                      original: panel.item,
                      anchor: panel.anchor,
                    })
                }}
                onDuplicate={() => {
                  if (panel.item.kind === 'event')
                    setPanel({
                      kind: 'edit',
                      draft: { ...draftFromOccurrence(panel.item.occurrence), rrule: null },
                      anchor: panel.anchor,
                    })
                }}
                onDelete={() => {
                  if (panel.item.kind === 'event')
                    setPanel({ kind: 'delete', item: panel.item, anchor: panel.anchor })
                }}
              />
            )
          ) : (
            <div className="dt-cal-editor">
              <strong>
                {t(
                  panel.kind === 'move'
                    ? 'Reschedule event'
                    : panel.kind === 'calendar-delete'
                      ? 'Delete calendar and its events?'
                      : 'Delete event?'
                )}
              </strong>
              {panel.kind !== 'calendar-delete' && panel.item.occurrence.recurring && (
                <ScopeSelect scope={scope} onChange={setScope} />
              )}
              <div className="dt-cal-editor-footer">
                <button disabled={busy} onClick={close}>
                  {t('Cancel')}
                </button>
                <button
                  className="dt-cal-primary"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () => {
                        if (panel.kind === 'calendar-delete')
                          return api.deleteCalendar(panel.calendar.id)
                        if (panel.kind === 'delete')
                          return api.deleteEvent(panel.item.occurrence.event_id, {
                            scope,
                            occurrence: panel.item.occurrence.occurrence,
                          })
                        if (panel.kind === 'move')
                          return api.updateEvent(
                            panel.item.occurrence.event_id,
                            {
                              start: panel.item.allDay
                                ? dateKey(panel.start)
                                : panel.start.toISOString(),
                              end: panel.item.allDay ? dateKey(panel.end) : panel.end.toISOString(),
                            },
                            { scope, occurrence: panel.item.occurrence.occurrence }
                          )
                        return Promise.resolve()
                      },
                      () => setPanel(null)
                    )
                  }
                >
                  {t(panel.kind === 'move' ? 'Save' : 'Delete')}
                </button>
              </div>
            </div>
          )}
        </AnchoredPopover>
      )}
    </section>
  )
}
