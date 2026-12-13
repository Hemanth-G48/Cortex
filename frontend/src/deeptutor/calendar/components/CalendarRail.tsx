// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/CalendarRail.tsx @ 1961fbe
// Modified for Cortex: removed the task-board section, the workspace
// layers toggles and the notification-permission footer (no task board,
// workspaces or reminder runtime yet — reminders are step 4); next/link
// and react-i18next replaced; kept MiniMonth + calendars + export.

'use client'

import { useState, type CSSProperties, type FormEvent } from 'react'
import {
  Check,
  Download,
  MoreHorizontal,
  Plus,
  Trash2,
} from 'lucide-react'
import { useTranslation } from '../shared/useTranslation'
import Tooltip from '../shared/Tooltip'
import { useMenuPopover } from '../shared/useMenuPopover'
import type { CalendarEntry } from '../transport/api'
import { MiniMonth } from './MiniMonth'

export const CALENDAR_COLORS = [
  '#2f6fde',
  '#0f8b6c',
  '#d9730d',
  '#e03e3e',
  '#8a5cc2',
  '#c14c8a',
  '#2b8bb3',
  '#c29318',
  '#787774',
]

export function calendarName(calendar: CalendarEntry, t: (key: string) => string): string {
  return calendar.is_default && !calendar.name ? t('My calendar') : calendar.name
}

export function CalendarRail({
  cursor,
  range,
  weekStart,
  now,
  onPick,
  calendars,
  onUpdateCalendar,
  onCreateCalendar,
  onDeleteCalendar,
  onExportCalendar,
  onExportAll,
}: {
  cursor: Date
  range: [string, string]
  weekStart: number
  now: Date
  onPick: (day: Date) => void
  calendars: CalendarEntry[]
  onUpdateCalendar: (
    calendar: CalendarEntry,
    changes: Partial<Pick<CalendarEntry, 'name' | 'color' | 'visible'>>
  ) => void
  onCreateCalendar: (name: string, color: string) => void
  onDeleteCalendar: (calendar: CalendarEntry) => void
  onExportCalendar: (calendar: CalendarEntry) => void
  onExportAll: () => void
}) {
  const { t } = useTranslation()
  return (
    <aside className="dt-cal-rail" aria-label={t('Calendar sidebar')}>
      <MiniMonth cursor={cursor} range={range} weekStart={weekStart} today={now} onPick={onPick} />

      <section className="dt-cal-rail-section">
        <div className="dt-cal-rail-label">
          <span>{t('Calendars')}</span>
          <button type="button" className="dt-cal-rail-link" onClick={onExportAll}>
            {t('Export all calendars')}
          </button>
        </div>
        <ul className="dt-cal-calendar-list">
          {calendars.map(calendar => (
            <CalendarRow
              key={calendar.id}
              calendar={calendar}
              onUpdate={changes => onUpdateCalendar(calendar, changes)}
              onDelete={() => onDeleteCalendar(calendar)}
              onExport={() => onExportCalendar(calendar)}
            />
          ))}
        </ul>
        <NewCalendar used={calendars.map(calendar => calendar.color)} onCreate={onCreateCalendar} />
      </section>
    </aside>
  )
}

function Swatch({ color, checked }: { color: string; checked: boolean }) {
  return (
    <span
      aria-hidden
      className="dt-cal-swatch"
      data-checked={checked || undefined}
      style={{ '--ev': color } as CSSProperties}
    >
      {checked && <Check size={11} strokeWidth={3} />}
    </span>
  )
}

function CalendarRow({
  calendar,
  onUpdate,
  onDelete,
  onExport,
}: {
  calendar: CalendarEntry
  onUpdate: (changes: Partial<Pick<CalendarEntry, 'name' | 'color' | 'visible'>>) => void
  onDelete: () => void
  onExport: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const rootRef = useMenuPopover<HTMLLIElement>(open, setOpen)
  const label = calendarName(calendar, t)

  if (renaming)
    return (
      <li>
        <form
          className="dt-cal-calendar-form"
          onSubmit={event => {
            event.preventDefault()
            if (name.trim()) onUpdate({ name: name.trim() })
            setRenaming(false)
          }}
        >
          <Swatch color={calendar.color} checked={calendar.visible} />
          <input
            autoFocus
            aria-label={t('Calendar name')}
            value={name}
            maxLength={80}
            onChange={event => setName(event.target.value)}
            onBlur={() => setRenaming(false)}
            onKeyDown={event => {
              if (event.key === 'Escape') setRenaming(false)
            }}
          />
        </form>
      </li>
    )

  return (
    <li ref={rootRef} className="dt-cal-calendar-item">
      <button
        type="button"
        role="checkbox"
        aria-checked={calendar.visible}
        className="dt-cal-calendar-row"
        onClick={() => onUpdate({ visible: !calendar.visible })}
      >
        <Swatch color={calendar.color} checked={calendar.visible} />
        <span className="dt-cal-calendar-name">{label}</span>
      </button>
      <Tooltip label={t('Calendar options')} suppressed={open}>
        <button
          type="button"
          aria-label={t('Calendar options')}
          aria-haspopup="menu"
          aria-expanded={open}
          className="dt-cal-icon-button dt-cal-calendar-more"
          onClick={() => setOpen(value => !value)}
        >
          <MoreHorizontal size={14} strokeWidth={1.8} />
        </button>
      </Tooltip>
      {open && (
        <div role="menu" aria-label={label} className="dt-popover dt-cal-calendar-menu">
          <div className="dt-cal-color-grid" role="group" aria-label={t('Color')}>
            {CALENDAR_COLORS.map(color => (
              <button
                key={color}
                type="button"
                role="menuitemradio"
                aria-checked={color === calendar.color}
                aria-label={color}
                className="dt-cal-color"
                style={{ '--ev': color } as CSSProperties}
                onClick={() => {
                  onUpdate({ color })
                  setOpen(false)
                }}
              >
                {color === calendar.color && <Check size={11} strokeWidth={3} />}
              </button>
            ))}
          </div>
          <button
            type="button"
            role="menuitem"
            className="dt-menu-item"
            onClick={() => {
              setOpen(false)
              onExport()
            }}
          >
            <Download size={14} strokeWidth={1.8} />
            {t('Export .ics')}
          </button>
          <button
            type="button"
            role="menuitem"
            className="dt-menu-item"
            onClick={() => {
              setName(label)
              setRenaming(true)
              setOpen(false)
            }}
          >
            {t('Rename')}
          </button>
          {!calendar.is_default && (
            <button
              type="button"
              role="menuitem"
              className="dt-menu-item dt-cal-danger"
              onClick={() => {
                setOpen(false)
                onDelete()
              }}
            >
              <Trash2 size={14} strokeWidth={1.8} />
              {t('Delete calendar')}
            </button>
          )}
        </div>
      )}
    </li>
  )
}

function NewCalendar({
  used,
  onCreate,
}: {
  used: string[]
  onCreate: (name: string, color: string) => void
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const color = CALENDAR_COLORS.find(candidate => !used.includes(candidate)) ?? CALENDAR_COLORS[0]
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (name.trim()) onCreate(name.trim(), color)
    setName('')
    setEditing(false)
  }
  if (!editing)
    return (
      <button
        type="button"
        className="dt-cal-calendar-row dt-cal-add"
        onClick={() => setEditing(true)}
      >
        <Plus aria-hidden size={14} strokeWidth={1.8} />
        <span>{t('New calendar')}</span>
      </button>
    )
  return (
    <form className="dt-cal-calendar-form" onSubmit={submit}>
      <Swatch color={color} checked />
      <input
        autoFocus
        aria-label={t('Calendar name')}
        placeholder={t('Calendar name')}
        value={name}
        maxLength={80}
        onChange={event => setName(event.target.value)}
        onBlur={() => {
          if (!name.trim()) setEditing(false)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') setEditing(false)
        }}
      />
    </form>
  )
}
