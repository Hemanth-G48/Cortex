// Cortex file (not from DeepTutor). Step 4B + D4: open tasks you can block time for.
//
// Two ways to schedule a task, same result (one calendar event with task_id set):
//  - drag the chip onto the time grid (mouse; the grid's drop target is in TimeGrid), or
//  - press "Schedule" on the chip: a dialog asks for the day, start time and length
//    (the keyboard and touch path; there was none before).

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Dialog, Field, IconButton, Input, Select, Tooltip } from '../../../design/ui'
import { Calendar } from '../../../design/icons'
import { localIso } from '../../../utils/localDate'
import { formatDate, fromDateKey } from '../model/dates'
import { setTaskDragData, TASK_BLOCK_MINUTES, type DraggedTask } from '../../../utils/taskDrag'

export interface StripTask extends DraggedTask {
  due_date?: string | null
}

const SHOWN = 8
const LENGTHS = [15, 30, 45, 60, 90, 120, 180]

export function TaskStrip({
  tasks,
  day,
  busy,
  onSchedule,
}: {
  tasks: StripTask[]
  /** The day the calendar is showing: the dialog starts there. */
  day: Date
  busy: boolean
  onSchedule: (task: DraggedTask, slot: { start: Date; end: Date }) => Promise<boolean> | void
}) {
  const [scheduling, setScheduling] = useState<StripTask | null>(null)
  if (tasks.length === 0) return null
  const shown = tasks.slice(0, SHOWN)
  return (
    <section className="dt-cal-tasks" aria-label="Tasks to schedule">
      <h2 className="dt-cal-tasks-label" title="Drag a task onto the grid, or press its calendar button to pick a time">
        Tasks to schedule
      </h2>
      <ul className="dt-cal-tasks-list">
        {shown.map(task => (
          <li
            key={task.id}
            className="dt-cal-task"
            draggable
            onDragStart={event => setTaskDragData(event.dataTransfer, task)}
          >
            <span className="dt-cal-task-title" title={task.title}>
              {task.title}
            </span>
            {task.due_date && (
              <span className="dt-cal-task-due">Due {formatDate(fromDateKey(task.due_date), 'en', { month: 'short', day: 'numeric' })}</span>
            )}
            <Tooltip content="Schedule on the calendar">
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={`Schedule “${task.title}”`}
                onClick={() => setScheduling(task)}
              >
                <Calendar size={14} aria-hidden />
              </IconButton>
            </Tooltip>
          </li>
        ))}
      </ul>
      <p className="dt-cal-tasks-hint">
        <span className="ds-sr-only">Drag a task onto the grid, or press its calendar button to pick a time. </span>
        {tasks.length > SHOWN && (
          <>
            +{tasks.length - SHOWN} more in <Link to="/tasks">Tasks</Link>
          </>
        )}
      </p>
      {scheduling && (
        <ScheduleTaskDialog
          task={scheduling}
          day={day}
          busy={busy}
          onClose={() => setScheduling(null)}
          onSchedule={async slot => {
            const result = await onSchedule(scheduling, slot)
            if (result !== false) setScheduling(null)
          }}
        />
      )}
    </section>
  )
}

function ScheduleTaskDialog({
  task,
  day,
  busy,
  onClose,
  onSchedule,
}: {
  task: StripTask
  day: Date
  busy: boolean
  onClose: () => void
  onSchedule: (slot: { start: Date; end: Date }) => void | Promise<void>
}) {
  const [date, setDate] = useState(localIso(day))
  const [time, setTime] = useState('09:00')
  const [length, setLength] = useState(TASK_BLOCK_MINUTES)
  const [showError, setShowError] = useState(false)
  const submit = () => {
    const start = new Date(`${date}T${time}`)
    if (!date || !time || Number.isNaN(start.getTime())) {
      setShowError(true)
      return
    }
    void onSchedule({ start, end: new Date(start.getTime() + length * 60_000) })
  }
  return (
    <Dialog
      open
      size="sm"
      title="Schedule task"
      description={`Blocks time on your calendar for “${task.title}”. The task itself stays as it is.`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy}>
            Schedule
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
        <div className="dt-cal-form-grid">
          <Field label="Day" required error={showError && !date ? 'Pick a day.' : undefined}>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
          </Field>
          <Field label="Start time" required error={showError && !time ? 'Pick a start time.' : undefined}>
            <Input type="time" value={time} onChange={e => setTime(e.target.value)} />
          </Field>
        </div>
        <Field label="Length">
          <Select value={length} onChange={e => setLength(Number(e.target.value))}>
            {LENGTHS.map(minutes => (
              <option key={minutes} value={minutes}>
                {minutes} minutes
              </option>
            ))}
          </Select>
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  )
}
