// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/ItemDetails.tsx @ 1961fbe
// Modified for Cortex: dropped TaskDetails/ReviewDetails/
// AutomationDetails/FootprintDetails (task board, reviews, automations
// and footprints do not exist in Cortex) and the task time-block row;
// next/link removed; i18n stand-in; copied HeaderActionButton.

'use client'

import type { CSSProperties, ReactNode } from 'react'
import {
  Bell,
  CalendarDays,
  Copy,
  MapPin,
  Pencil,
  Repeat,
  Sparkles,
  Text,
  Trash2,
  X,
} from 'lucide-react'
import { useTranslation } from '../shared/useTranslation'
import HeaderActionButton from '../shared/HeaderActionButton'
import { formatDate, fromDateKey } from '../model/dates'
import { describeReminder, describeWhen } from '../model/describe'
import type { CalendarItem, EventItem } from '../model/items'
import { describeRule } from '../model/recurrence'
import type { CalendarEntry } from '../transport/api'
import { calendarName } from './CalendarRail'
import { itemTitle } from './ItemChip'

function Row({ icon: Icon, children }: { icon: typeof Bell; children: ReactNode }) {
  return (
    <div className="dt-cal-detail-row">
      <Icon aria-hidden size={15} strokeWidth={1.7} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function Head({
  color,
  title,
  sub,
  actions,
}: {
  color: string
  title: string
  sub?: ReactNode
  actions: ReactNode
}) {
  return (
    <>
      <div className="dt-cal-detail-actions">{actions}</div>
      <div className="dt-cal-detail-head">
        <span
          aria-hidden
          className="dt-cal-detail-square"
          style={{ '--ev': color } as CSSProperties}
        />
        <div className="min-w-0">
          <h3 className="dt-cal-detail-title">{title}</h3>
          {sub && <p className="dt-cal-detail-sub">{sub}</p>}
        </div>
      </div>
    </>
  )
}

export function EventDetails({
  item,
  calendars,
  onEdit,
  onDuplicate,
  onDelete,
  onClose,
}: {
  item: EventItem
  calendars: CalendarEntry[]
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
    <div className="dt-cal-detail">
      <Head
        color={item.color}
        title={itemTitle(item, t)}
        sub={describeWhen(item.start, item.end, item.allDay, locale)}
        actions={
          <>
            <HeaderActionButton icon={Pencil} label={t('Edit event')} onClick={onEdit} />
            <HeaderActionButton icon={Copy} label={t('Duplicate')} onClick={onDuplicate} />
            <HeaderActionButton icon={Trash2} label={t('Delete event')} onClick={onDelete} />
            <HeaderActionButton icon={X} label={t('Close')} onClick={onClose} />
          </>
        }
      />
      {occurrence.rrule && (
        <Row icon={Repeat}>{describeRule(occurrence.rrule, item.start, locale, t)}</Row>
      )}
      {occurrence.location && <Row icon={MapPin}>{occurrence.location}</Row>}
      {occurrence.notes && (
        <Row icon={Text}>
          <p className="dt-cal-detail-notes">{occurrence.notes}</p>
        </Row>
      )}
      {occurrence.reminders.length > 0 && (
        <Row icon={Bell}>
          {occurrence.reminders
            .map(minutes => describeReminder(minutes, occurrence.all_day, locale, t))
            .join(' · ')}
        </Row>
      )}
      {calendar && (
        <Row icon={CalendarDays}>
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className="dt-cal-chip-dot"
              style={{ '--ev': calendar.color } as CSSProperties}
            />
            {calendarName(calendar, t)}
          </span>
        </Row>
      )}
      {occurrence.source === 'dito' && <Row icon={Sparkles}>{t('Scheduled by Dito')}</Row>}
    </div>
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
  const { t, i18n } = useTranslation()
  return (
    <div className="dt-cal-detail">
      <div className="dt-cal-detail-actions">
        <HeaderActionButton icon={X} label={t('Close')} onClick={onClose} />
      </div>
      <p className="dt-cal-daylist-title">
        {formatDate(day, i18n.language, { weekday: 'long', month: 'long', day: 'numeric' })}
      </p>
      <div className="dt-cal-daylist">
        {items.map(item => (
          <div key={item.key}>{renderChip(item, element => onOpen(item, element))}</div>
        ))}
      </div>
    </div>
  )
}

// Re-exported so callers that only need the month-day formatter keep one import.
export { fromDateKey }
