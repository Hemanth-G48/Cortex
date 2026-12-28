import { useState } from 'react';
import { Badge, Button, Checkbox, Field, Input, Textarea } from '../../design/ui';
import type { LearningSchedule } from '../../services/api';
import { fmtDate, fmtMins, SCHEDULE_MODES } from './helpers';
import { ScheduleProposalPanel } from './ScheduleProposalPanel';

export interface ScheduleParams {
  mode: string;
  daily_hours: number | null;
  modules_per_day: number | null;
  time_slots: string[];
  instruction: string | null;
}

interface Props {
  planId: number;
  schedule: LearningSchedule | null;
  busy: boolean;
  /** Creating or regenerating. */
  building: boolean;
  /** A session is live, or a start/complete is running: day Start buttons wait. */
  sessionLocked: boolean;
  busyTaskId: number | null;
  onCreate: (p: ScheduleParams) => void;
  onClear: () => void;
  onSchedule: (s: LearningSchedule) => void;
  onToggle: (taskId: number) => void;
  onStartTask: (taskId: number) => void;
}

/** Study Schedule: roadmap -> day-by-day plan. Built only on an explicit click; reading it never calls the AI. */
export const ScheduleCard = ({ planId, schedule, busy, building, sessionLocked, busyTaskId, onCreate, onClear, onSchedule, onToggle, onStartTask }: Props) => {
  // The form starts from the stored parameters so "Regenerate" reuses them.
  const p = schedule?.params;
  const [mode, setMode] = useState(schedule?.mode ?? 'daily_hours');
  const [dailyHours, setDailyHours] = useState(String(p?.daily_hours ?? 1));
  const [modulesPerDay, setModulesPerDay] = useState(String(p?.modules_per_day ?? 5));
  const [timeSlotsRaw, setTimeSlotsRaw] = useState((p?.time_slots ?? []).join(', ') || '07:00-08:00');
  const [instruction, setInstruction] = useState(p?.instruction ?? '');

  const create = () => {
    const hours = parseFloat(dailyHours);
    const modules = parseInt(modulesPerDay, 10);
    onCreate({
      mode,
      daily_hours: mode === 'daily_hours' || mode === 'hybrid' ? (Number.isFinite(hours) ? hours : 1) : null,
      modules_per_day: mode === 'modules_per_day' || mode === 'hybrid' ? (Number.isFinite(modules) ? modules : 5) : null,
      time_slots: mode === 'time_slots' ? timeSlotsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
      instruction: mode === 'ai_instruction' ? instruction.trim() || null : null,
    });
  };

  return (
    <section className="lp-card" aria-labelledby="lp-schedule-title">
      <div className="lp-card-head">
        <h2 id="lp-schedule-title" className="lp-card-title">Study Schedule</h2>
        <span className="lp-grow" />
        {schedule && (
          <>
            <span className="lp-hint">{schedule.engine === 'ai' ? 'AI-planned' : 'planned'} · {fmtDate(schedule.generated_at)}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>Clear</Button>
          </>
        )}
      </div>
      <p className="lp-card-sub">Your personalised roadmap, scheduled the way you want to study. Built only when you click: reading it never calls the AI.</p>

      {!schedule && (
        <div className="lp-form">
          <div className="lp-modes" role="group" aria-label="How do you want to study?">
            {SCHEDULE_MODES.map((m) => (
              <button key={m.key} type="button" className="lp-mode" aria-pressed={mode === m.key} title={m.hint} onClick={() => setMode(m.key)}>{m.label}</button>
            ))}
          </div>
          <div className="lp-sched-fields">
            {(mode === 'daily_hours' || mode === 'hybrid') && (
              <Field label="Hours per day"><Input type="number" min={0.25} max={12} step={0.25} value={dailyHours} onChange={(e) => setDailyHours(e.target.value)} /></Field>
            )}
            {(mode === 'modules_per_day' || mode === 'hybrid') && (
              <Field label="Tasks / modules per day"><Input type="number" min={1} max={30} step={1} value={modulesPerDay} onChange={(e) => setModulesPerDay(e.target.value)} /></Field>
            )}
            {mode === 'time_slots' && (
              <Field label="Daily time slots (comma-separated)"><Input value={timeSlotsRaw} onChange={(e) => setTimeSlotsRaw(e.target.value)} placeholder="07:00-08:00, 20:00-21:00" /></Field>
            )}
            {mode === 'ai_instruction' && (
              <div className="is-wide">
                <Field label="Describe how you want to study">
                  <Textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. 1 hour every morning at 7am, plus 2 hours on Saturday. No more than 3 topics a day. I like deep dives." />
                </Field>
              </div>
            )}
          </div>
          <div className="lp-row">
            <Button variant="primary" size="sm" loading={building} disabled={busy && !building} onClick={create}>{building ? 'Planning…' : 'Create study plan'}</Button>
            {mode === 'ai_instruction' && <span className="lp-hint">The AI assigns your real roadmap tasks to days. It can't invent new ones. Falls back to 1h/day if AI is unavailable.</span>}
          </div>
        </div>
      )}

      {/* P6-INT-5 (P6-21): a regenerated schedule waits here; nothing changes until accepted. */}
      {schedule?.proposed && <ScheduleProposalPanel planId={planId} proposal={schedule.proposed} onSchedule={onSchedule} />}

      {schedule && (
        <>
          {schedule.stale && (
            <p className="lp-notice is-warning" role="status">
              <span className="lp-notice-body">Task progress changed since this schedule was built. The layout may no longer match.</span>
              <Button size="sm" loading={building} disabled={busy && !building} onClick={create}>{building ? 'Planning…' : 'Regenerate'}</Button>
            </p>
          )}
          <p className="lp-stats">
            <span><strong>{schedule.stats.days}</strong> day{schedule.stats.days === 1 ? '' : 's'}</span>
            <span><strong>{schedule.stats.total_hours}</strong>h total</span>
            <span><strong>{schedule.stats.remaining_tasks}</strong> task{schedule.stats.remaining_tasks === 1 ? '' : 's'} to do</span>
            {schedule.stats.estimated_end_date && <span>ends {schedule.stats.estimated_end_date}</span>}
            {schedule.stats.done_tasks > 0 && <span>{schedule.stats.done_tasks} already done (skipped)</span>}
            {schedule.stats.days === 0 && schedule.note && <span className="lp-done">{schedule.note}</span>}
          </p>
          <div className="lp-days">
            {schedule.days.map((day) => {
              const firstOpen = day.tasks.find((st) => !st.done);
              return (
                <div key={day.day} className="lp-day">
                  <div className="lp-day-head">
                    <span className="lp-day-title">Day {day.day} · {day.label}</span>
                    {day.slots.map((s) => <Badge key={s} tone="info" icon={false}>{s}</Badge>)}
                    <Badge tone="primary" icon={false}>{fmtMins(day.total_minutes)}</Badge>
                    <span className="lp-grow" />
                    <Button
                      size="sm"
                      disabled={sessionLocked || !firstOpen}
                      title={firstOpen ? `Start a session on “${firstOpen.title}”` : 'All tasks on this day are done'}
                      onClick={() => firstOpen && onStartTask(firstOpen.task_id)}
                    >
                      Start
                    </Button>
                  </div>
                  {day.tasks.length === 0 ? (
                    <p className="lp-empty">Rest day. Nothing scheduled.</p>
                  ) : (
                    <ul className="lp-tasks">
                      {day.tasks.map((st) => (
                        <li key={st.task_id} className={`lp-task${st.done ? ' is-done' : ''}`}>
                          <Checkbox checked={st.done} disabled={busyTaskId === st.task_id} onChange={() => onToggle(st.task_id)} label={<span className="ds-sr-only">Mark {st.title}</span>} />
                          <span className="lp-task-title">{st.title}</span>
                          {st.est_time && <Badge tone="primary" icon={false}>{st.est_time}</Badge>}
                          {st.resource_url && <a className="lp-link" href={st.resource_url} target="_blank" rel="noreferrer" title={st.resource_title ?? st.resource_url}>Open resource</a>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
};
