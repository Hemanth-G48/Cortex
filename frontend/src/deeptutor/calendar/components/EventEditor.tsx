// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/EventEditor.tsx @ 1961fbe
// Modified for Cortex: react-i18next replaced by the local stand-in; the floating
// card is now the design Dialog and every control is a design primitive (Field,
// Input, Select, Switch, Button, Tag); the draft/recurrence logic is upstream.

'use client'

import { useState, type CSSProperties } from 'react'
import { Button, Dialog, Field, Input, Select, Switch, Tag, Textarea } from '../../../design/ui'
import { useTranslation } from '../shared/useTranslation'
import { addDays, dateKey, formatWeekday, fromDateKey } from '../model/dates'
import { lastDay, withAllDay, type EventDraft } from '../model/draft'
import {
  buildRule,
  changeFrequency,
  defaultRule,
  detectPreset,
  parseRule,
  presetRule,
  type Frequency,
  type RepeatPreset,
} from '../model/recurrence'
import type { CalendarEntry, EditScope } from '../transport/api'
import { CALENDAR_COLORS } from '../model/palette'
import { calendarName } from './CalendarRail'

function dateValue(date: Date, allDay: boolean) {
  if (allDay) return dateKey(date)
  return `${dateKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const REPEAT_OPTIONS = [
  ['none', 'Does not repeat'],
  ['daily', 'Daily'],
  ['weekdays', 'Every weekday'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['monthlyWeekday', 'Monthly on this weekday'],
  ['yearly', 'Yearly'],
  ['custom', 'Custom repeat'],
] as const

export function EventEditor({
  initial,
  calendars,
  recurring,
  editing,
  busy,
  error,
  onSave,
  onClose,
}: {
  initial: EventDraft
  calendars: CalendarEntry[]
  recurring: boolean
  /** true when changing an existing event (title "Edit event"), false for a new one. */
  editing: boolean
  busy: boolean
  error: string
  onSave: (draft: EventDraft, scope: EditScope) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const [draft, setDraft] = useState(initial)
  const [scope, setScope] = useState<EditScope>('this')
  const [preset, setPreset] = useState<RepeatPreset>(detectPreset(initial.rrule, initial.start))
  const [rule, setRule] = useState(parseRule(initial.rrule) ?? defaultRule('WEEKLY', initial.start))
  const [customReminder, setCustomReminder] = useState(10)
  const [addingReminder, setAddingReminder] = useState(false)
  const change = (patch: Partial<EventDraft>) => setDraft(d => ({ ...d, ...patch }))
  const applyRule = (next: typeof rule) => {
    setRule(next)
    if (recurring) setScope('all')
    change({ rrule: buildRule(next, draft.allDay) })
  }
  const valid = Number.isFinite(draft.start.getTime()) && draft.end > draft.start
  const calendarId = draft.calendarId ?? calendars.find(c => c.is_default)?.id ?? ''
  const calendarColor = calendars.find(c => c.id === calendarId)?.color ?? CALENDAR_COLORS[0]
  const addReminder = () => {
    change({ reminders: [...new Set([...draft.reminders, customReminder])] })
    setAddingReminder(false)
  }
  const submit = () => {
    if (valid && !busy)
      onSave(draft, recurring ? (draft.rrule !== initial.rrule && scope === 'this' ? 'all' : scope) : 'all')
  }

  return (
    <Dialog
      open
      size="md"
      title={t(editing ? 'Edit event' : 'New event')}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={!valid}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <form
        className="dt-cal-form"
        noValidate
        onSubmit={event => {
          event.preventDefault()
          submit()
        }}
      >
        <Field label={t('Event title')}>
          <Input
            autoFocus
            placeholder={t('Add a title')}
            maxLength={200}
            value={draft.title}
            onChange={e => change({ title: e.target.value })}
          />
        </Field>

        <div className="dt-cal-form-grid">
          <Field label={t('Starts')} required>
            <Input
              required
              type={draft.allDay ? 'date' : 'datetime-local'}
              value={dateValue(draft.start, draft.allDay)}
              onChange={e => {
                if (!e.target.value) return
                const start = draft.allDay ? fromDateKey(e.target.value) : new Date(e.target.value)
                change({
                  start,
                  end:
                    start >= draft.end
                      ? new Date(start.getTime() + (draft.end.getTime() - draft.start.getTime()))
                      : draft.end,
                })
              }}
            />
          </Field>
          <Field label={t('Ends')} required error={valid ? undefined : t('The end must be after the start.')}>
            <Input
              required
              type={draft.allDay ? 'date' : 'datetime-local'}
              value={dateValue(lastDay(draft), draft.allDay)}
              onChange={e => {
                if (e.target.value)
                  change({
                    end: draft.allDay ? addDays(fromDateKey(e.target.value), 1) : new Date(e.target.value),
                  })
              }}
            />
          </Field>
        </div>

        <div className="dt-cal-form-grid">
          <div className="dt-cal-switch">
            <Switch
              label={t('All day')}
              checked={draft.allDay}
              onChange={e => setDraft(withAllDay(draft, e.target.checked))}
            />
          </div>
          <Field label={t('Repeat')}>
            <Select
              value={preset}
              onChange={e => {
                const p = e.target.value as RepeatPreset
                setPreset(p)
                if (recurring) setScope('all')
                change({
                  rrule: p === 'custom' ? buildRule(rule, draft.allDay) : presetRule(p, draft.start, draft.allDay),
                })
              }}
            >
              {REPEAT_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {preset === 'custom' && (
          <fieldset className="dt-cal-repeat">
            <legend>{t('Custom repeat')}</legend>
            <div className="dt-cal-form-grid">
              <Field label={t('Every')}>
                <Input
                  type="number"
                  min={1}
                  max={1000}
                  value={rule.interval}
                  onChange={e => applyRule({ ...rule, interval: Math.max(1, Number(e.target.value)) })}
                />
              </Field>
              <Field label={t('Frequency')}>
                <Select value={rule.freq} onChange={e => applyRule(changeFrequency(rule, e.target.value as Frequency))}>
                  {(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const).map(f => (
                    <option key={f} value={f}>
                      {t({ DAILY: 'Days', WEEKLY: 'Weeks', MONTHLY: 'Months', YEARLY: 'Years' }[f])}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {rule.freq === 'WEEKLY' && (
              <div className="dt-cal-weekdays" role="group" aria-label={t('Repeat on')}>
                {Array.from({ length: 7 }, (_, i) => (
                  <Button
                    key={i}
                    size="sm"
                    variant={rule.byDay.includes(i) ? 'primary' : 'secondary'}
                    aria-pressed={rule.byDay.includes(i)}
                    aria-label={formatWeekday(new Date(2026, 9, 18 + i), i18n.language)}
                    onClick={() =>
                      applyRule({
                        ...rule,
                        byDay: rule.byDay.includes(i) ? rule.byDay.filter(d => d !== i) : [...rule.byDay, i],
                      })
                    }
                  >
                    {formatWeekday(new Date(2026, 9, 18 + i), i18n.language)}
                  </Button>
                ))}
              </div>
            )}
            <div className="dt-cal-form-grid">
              <Field label={t('Repeat ends')}>
                <Select
                  value={rule.end.kind}
                  onChange={e =>
                    applyRule({
                      ...rule,
                      end:
                        e.target.value === 'count'
                          ? { kind: 'count', count: 10 }
                          : e.target.value === 'until'
                            ? { kind: 'until', date: dateKey(addDays(draft.start, 30)) }
                            : { kind: 'never' },
                    })
                  }
                >
                  <option value="never">{t('Never')}</option>
                  <option value="until">{t('On date')}</option>
                  <option value="count">{t('After occurrences')}</option>
                </Select>
              </Field>
              {rule.end.kind === 'count' && (
                <Field label={t('Occurrence count')}>
                  <Input
                    type="number"
                    min={1}
                    max={10000}
                    value={rule.end.count}
                    onChange={e => applyRule({ ...rule, end: { kind: 'count', count: Math.max(1, Number(e.target.value)) } })}
                  />
                </Field>
              )}
              {rule.end.kind === 'until' && (
                <Field label={t('Repeat until')}>
                  <Input
                    type="date"
                    min={dateKey(draft.start)}
                    value={rule.end.date}
                    onChange={e => applyRule({ ...rule, end: { kind: 'until', date: e.target.value } })}
                  />
                </Field>
              )}
            </div>
          </fieldset>
        )}

        <div className="dt-cal-form-grid">
          <Field label={t('Calendar')}>
            <Select value={calendarId} onChange={e => change({ calendarId: e.target.value })}>
              {calendars.map(c => (
                <option key={c.id} value={c.id}>
                  {calendarName(c, t)}
                </option>
              ))}
            </Select>
          </Field>
          <div className="dt-cal-colors" role="radiogroup" aria-label={t('Event color')}>
          <button
            type="button"
            role="radio"
            aria-checked={!draft.color}
            aria-label={t('Calendar color')}
            title={t('Calendar color')}
            className="dt-cal-color is-default"
            style={{ '--ev': calendarColor } as CSSProperties}
            onClick={() => change({ color: null })}
          />
          {CALENDAR_COLORS.filter(c => c !== calendarColor).map(c => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={draft.color === c}
              aria-label={c}
              title={c}
              className="dt-cal-color"
              style={{ '--ev': c } as CSSProperties}
              onClick={() => change({ color: c })}
            />
          ))}
        </div>
        </div>

        <Field label={t('Location')}>
          <Input placeholder={t('Add location')} value={draft.location} maxLength={300} onChange={e => change({ location: e.target.value })} />
        </Field>
        <Field label={t('Notes')}>
          <Textarea placeholder={t('Add notes')} rows={2} maxLength={5000} value={draft.notes} onChange={e => change({ notes: e.target.value })} />
        </Field>

        <div className="dt-cal-reminders" role="group" aria-label={t('Reminders')}>
          <span className="dt-cal-reminders-label">{t('Reminders')}</span>
          <div className="dt-cal-reminder-list">
            {draft.reminders.map(minutes => (
              <Tag key={minutes} onRemove={() => change({ reminders: draft.reminders.filter(n => n !== minutes) })}>
                {minutes < 0 ? t('On the day at 09:00') : t('{{minutes}} minutes before', { minutes })}
              </Tag>
            ))}
            {draft.reminders.length < 5 &&
              (addingReminder ? (
                <span className="dt-cal-reminder-add">
                  <Field label={t('Minutes before')} hideLabel>
                    <Input
                      autoFocus
                      size="sm"
                      type="number"
                      min={0}
                      max={40320}
                      value={customReminder}
                      onChange={e => setCustomReminder(Number(e.target.value))}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addReminder()
                        }
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setAddingReminder(false)
                        }
                      }}
                    />
                  </Field>
                  <span>{t('minutes before')}</span>
                  <Button size="sm" variant="secondary" onClick={addReminder}>
                    {t('Add reminder')}
                  </Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setAddingReminder(true)}>
                  {t(draft.reminders.length ? 'Add reminder' : 'Add a reminder')}
                </Button>
              ))}
            {draft.allDay && !draft.reminders.includes(-540) && draft.reminders.length < 5 && (
              <Button size="sm" variant="ghost" onClick={() => change({ reminders: [...draft.reminders, -540] })}>
                {t('On the day at 09:00')}
              </Button>
            )}
          </div>
        </div>

        {recurring && <ScopeSelect scope={scope} onChange={setScope} allowThis={draft.rrule === initial.rrule} />}

        {error && (
          <p role="alert" className="dt-cal-form-error">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  )
}

export function ScopeSelect({
  scope,
  onChange,
  allowThis = true,
}: {
  scope: EditScope
  onChange: (scope: EditScope) => void
  allowThis?: boolean
}) {
  const { t } = useTranslation()
  return (
    <Field label={t('Apply to')}>
      <Select value={scope} onChange={e => onChange(e.target.value as EditScope)}>
        <option value="this" disabled={!allowThis}>
          {t('This event')}
        </option>
        <option value="following">{t('This and following events')}</option>
        <option value="all">{t('All events in the series')}</option>
      </Select>
    </Field>
  )
}
