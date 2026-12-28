// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/CalendarRail.tsx @ 1961fbe
// Modified for Cortex: removed the task-board section, the workspace layers
// toggles and the notification-permission footer; next/link and react-i18next
// replaced; kept MiniMonth + calendars + export. Calendar options open in the
// design Popover, the "new calendar" row uses design Field/Input/Button.

'use client'

import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Check, Download, Pencil, Trash2 } from '../../../design/icons'
import { Button, Field, IconButton, Input, Popover } from '../../../design/ui'
import { Ellipsis, Plus } from '../../../design/icons'
import { useTranslation } from '../shared/useTranslation'
import { CALENDAR_COLORS } from '../model/palette'
import type { CalendarEntry } from '../transport/api'
import { MiniMonth } from './MiniMonth'

export { CALENDAR_COLORS }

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
  footer,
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
  /** Quiet note at the bottom of the rail (the reminder limit). */
  footer?: ReactNode
  onUpdateCalendar: (calendar: CalendarEntry, changes: Partial<Pick<CalendarEntry, 'name' | 'color' | 'visible'>>) => void
  onCreateCalendar: (name: string, color: string) => void
  onDeleteCalendar: (calendar: CalendarEntry) => void
  onExportCalendar: (calendar: CalendarEntry) => void
  onExportAll: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="dt-cal-rail" role="group" aria-label={t('Calendar sidebar')}>
      <MiniMonth cursor={cursor} range={range} weekStart={weekStart} today={now} onPick={onPick} />

      <section className="dt-cal-rail-section" aria-labelledby="dt-cal-calendars-label">
        <div className="dt-cal-rail-label">
          <h2 id="dt-cal-calendars-label">{t('Calendars')}</h2>
          <Button size="sm" variant="ghost" aria-label={t('Export all calendars')} leadingIcon={<Download size={14} aria-hidden />} onClick={onExportAll}>
            {t('Export all')}
          </Button>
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
      {footer && <div className="dt-cal-rail-foot">{footer}</div>}
    </div>
  )
}

function Swatch({ color, checked }: { color: string; checked: boolean }) {
  return (
    <span aria-hidden className="dt-cal-swatch" data-checked={checked || undefined} style={{ '--ev': color } as CSSProperties}>
      {checked && <Check size={12} strokeWidth={3} />}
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
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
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
          <Field label={t('Calendar name')} hideLabel>
            <Input
              autoFocus
              size="sm"
              value={name}
              maxLength={80}
              onChange={event => setName(event.target.value)}
              onBlur={() => setRenaming(false)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setRenaming(false)
                }
              }}
            />
          </Field>
        </form>
      </li>
    )

  return (
    <li className="dt-cal-calendar-item">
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
      <Popover
        label={`${label}: ${t('Calendar options')}`}
        placement="bottom-end"
        trigger={props => (
          <IconButton size="sm" variant="ghost" aria-label={`${t('Calendar options')}: ${label}`} {...props}>
            <Ellipsis size={16} aria-hidden />
          </IconButton>
        )}
      >
        {({ close }) => (
          <div className="dt-cal-calendar-menu">
            <div className="dt-cal-color-grid" role="radiogroup" aria-label={t('Color')}>
              {CALENDAR_COLORS.map(color => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={color === calendar.color}
                  aria-label={color}
                  title={color}
                  className="dt-cal-color"
                  style={{ '--ev': color } as CSSProperties}
                  onClick={() => {
                    onUpdate({ color })
                    close()
                  }}
                />
              ))}
            </div>
            <Button
              size="sm"
              variant="ghost"
              fullWidth
              leadingIcon={<Download size={14} aria-hidden />}
              onClick={() => {
                close()
                onExport()
              }}
            >
              {t('Export .ics')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              fullWidth
              leadingIcon={<Pencil size={14} aria-hidden />}
              onClick={() => {
                setName(label)
                setRenaming(true)
                close()
              }}
            >
              {t('Rename')}
            </Button>
            {!calendar.is_default && (
              <Button
                size="sm"
                variant="ghost"
                fullWidth
                className="dt-cal-danger"
                leadingIcon={<Trash2 size={14} aria-hidden />}
                onClick={() => {
                  close()
                  onDelete()
                }}
              >
                {t('Delete calendar')}
              </Button>
            )}
          </div>
        )}
      </Popover>
    </li>
  )
}

function NewCalendar({ used, onCreate }: { used: string[]; onCreate: (name: string, color: string) => void }) {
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
      <Button size="sm" variant="ghost" leadingIcon={<Plus size={14} aria-hidden />} onClick={() => setEditing(true)}>
        {t('New calendar')}
      </Button>
    )
  return (
    <form className="dt-cal-calendar-form" onSubmit={submit}>
      <Swatch color={color} checked />
      <Field label={t('Calendar name')} hideLabel>
        <Input
          autoFocus
          size="sm"
          placeholder={t('Calendar name')}
          value={name}
          maxLength={80}
          onChange={event => setName(event.target.value)}
          onBlur={() => {
            if (!name.trim()) setEditing(false)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setEditing(false)
            }
          }}
        />
      </Field>
    </form>
  )
}
