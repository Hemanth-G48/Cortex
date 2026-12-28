// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/ItemDetails.tsx @ 1961fbe
// Modified for Cortex: dropped TaskDetails/ReviewDetails/AutomationDetails/
// FootprintDetails (task board, reviews, automations and footprints do not exist
// in Cortex) and the task time-block row; next/link removed; i18n stand-in. The
// floating cards are now the design Drawer (event details) and Dialog (a day's list).

'use client'

import type { CSSProperties, ReactNode } from 'react'
import { Bell, CalendarDays, Copy, MapPin, Pencil, Repeat, Sparkles, Text, Trash2, Link2 } from '../../../design/icons'
import { Badge, Button, Dialog, Drawer } from '../../../design/ui'
import { useTranslation } from '../shared/useTranslation'
import { formatDate, fromDateKey } from '../model/dates'
import { describeReminder, describeWhen } from '../model/describe'
import type { CalendarItem, EventItem } from '../model/items'
import { describeRule } from '../model/recurrence'
import type { CalendarEntry } from '../transport/api'
import { calendarName } from './CalendarRail'
import { itemTitle } from './ItemChip'

function Row({ icon: Icon, label, children }: { icon: typeof Bell; label: string; children: ReactNode }) {
  return (
    <div className="dt-cal-detail-row">
      <Icon aria-hidden size={16} strokeWidth={1.7} />
      <div>
        <span className="dt-cal-detail-label">{label}</span>
        {children}
      </div>
    </div>
  )
}

/** Event details in a side drawer: when, where, notes, reminders, calendar, with Edit / Duplicate / Delete. */
export function EventDetails({
  item,
  calendars,
  busy,
  onEdit,
  onDuplicate,
  onDelete,
  onClose,
}: {
  item: EventItem
  calendars: CalendarEntry[]
  busy: boolean
  onEdit: () => void
  onDuplicate: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const { occurrence } = item
  const calendar = calendars.find(entry => entry.id === occurrence.calendar_id)
  return (
    <Drawer
      open
      size="sm"
      title={itemTitle(item, t)}
      description={describeWhen(item.start, item.end, item.allDay, locale)}
      onClose={onClose}
      footer={
        <>
          <Button variant="danger" aria-label={t('Delete event')} leadingIcon={<Trash2 size={16} aria-hidden />} onClick={onDelete} disabled={busy}>
            {t('Delete')}
          </Button>
          <Button variant="secondary" leadingIcon={<Copy size={16} aria-hidden />} onClick={onDuplicate} disabled={busy}>
            {t('Duplicate')}
          </Button>
          <Button variant="primary" aria-label={t('Edit event')} leadingIcon={<Pencil size={16} aria-hidden />} onClick={onEdit} disabled={busy}>
            {t('Edit')}
          </Button>
        </>
      }
    >
      <div className="dt-cal-detail" style={{ '--ev': item.color } as CSSProperties}>
        {occurrence.rrule && (
          <Row icon={Repeat} label={t('Repeats')}>
            {describeRule(occurrence.rrule, item.start, locale, t)}
          </Row>
        )}
        {occurrence.location && (
          <Row icon={MapPin} label={t('Location')}>
            {occurrence.location}
          </Row>
        )}
        {occurrence.notes && (
          <Row icon={Text} label={t('Notes')}>
            <p className="dt-cal-detail-notes">{occurrence.notes}</p>
          </Row>
        )}
        {occurrence.reminders.length > 0 && (
          <Row icon={Bell} label={t('Reminders')}>
            {occurrence.reminders.map(minutes => describeReminder(minutes, occurrence.all_day, locale, t)).join(' · ')}
          </Row>
        )}
        {calendar && (
          <Row icon={CalendarDays} label={t('Calendar')}>
            <span className="dt-cal-detail-calendar">
              <span aria-hidden className="dt-cal-chip-dot" />
              {calendarName(calendar, t)}
            </span>
          </Row>
        )}
        {occurrence.task_id && (
          <Row icon={Link2} label={t('Linked task')}>
            <Badge tone="info" variant="subtle">
              {t('Time block for a task')}
            </Badge>
          </Row>
        )}
        {occurrence.source === 'dito' && (
          <Row icon={Sparkles} label={t('Source')}>
            {t('Scheduled by Dito')}
          </Row>
        )}
      </div>
    </Drawer>
  )
}

/** Everything on one day, for a month cell that overflowed. */
export function DayList({
  day,
  items,
  onOpen,
  onClose,
  renderChip,
}: {
  day: Date
  items: CalendarItem[]
  onOpen: (item: CalendarItem, element: HTMLElement) => void
  onClose: () => void
  renderChip: (item: CalendarItem, onClick: (element: HTMLElement) => void) => ReactNode
}) {
  const { i18n } = useTranslation()
  return (
    <Dialog
      open
      size="sm"
      title={formatDate(day, i18n.language, { weekday: 'long', month: 'long', day: 'numeric' })}
      onClose={onClose}
    >
      <div className="dt-cal-daylist">
        {items.map(item => (
          <div key={item.key}>{renderChip(item, element => onOpen(item, element))}</div>
        ))}
      </div>
    </Dialog>
  )
}

// Re-exported so callers that only need the month-day formatter keep one import.
export { fromDateKey }
