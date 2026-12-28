import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { addDays, addMonths, eachDayOfInterval, endOfMonth, format, getDay, isToday, startOfMonth } from 'date-fns';
import { Badge, Button, Dialog, Field, IconButton, Input, Select, Tabs, useConfirm } from '../../design/ui';
import { ChevronLeft, ChevronRight, Plus } from '../../design/icons';
import { PageState } from '../../app/PageState';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { ScheduleEvent } from '../../services/api';
import { useMissions, useQuests } from '../questcentre/qcData';
import '../questcentre/quest-centre.css';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SHORT = DAYS.map((d) => d.slice(0, 3));

const mondayOf = (date: Date): Date => {
  const dow = date.getDay();
  const start = new Date(date);
  start.setDate(date.getDate() + (dow === 0 ? -6 : 1 - dow));
  start.setHours(0, 0, 0, 0);
  return start;
};
const dowOf = (date: Date): number => (date.getDay() === 0 ? 6 : date.getDay() - 1);
const dayKey = (d: Date): string => format(d, 'yyyy-MM-dd');

interface Due { key: string; kind: 'quest' | 'mission'; title: string; date: string }
type ViewMode = 'week' | 'month';

interface EventDialogProps {
  /** The event being edited, or null to add one on `day`. */
  event: ScheduleEvent | null;
  day: number;
  onClose: () => void;
}

/** Add or edit a recurring weekly event. Delete asks first. */
const EventDialog = ({ event, day, onClose }: EventDialogProps) => {
  const confirm = useConfirm();
  const [title, setTitle] = useState(event?.title ?? '');
  const [dow, setDow] = useState(String(event?.day_of_week ?? day));
  const [start, setStart] = useState(event?.start_time?.slice(0, 5) ?? '');
  const [end, setEnd] = useState(event?.end_time?.slice(0, 5) ?? '');
  const [submitted, setSubmitted] = useState(false);
  const titleError = title.trim() ? undefined : 'Enter a title for the event.';
  const endError = start && end && end <= start ? 'The end time must be after the start time.' : undefined;

  const save = useMutation(
    () => event
      ? endpoints.schedule.update(event.id, { title: title.trim(), day_of_week: Number(dow), start_time: start || null, end_time: end || null })
      : endpoints.schedule.create({ title: title.trim(), day_of_week: Number(dow), start_time: start || null, end_time: end || null, reference_type: null }),
    { invalidate: [['schedule']], success: event ? 'Event updated' : 'Event added', error: "Couldn't save the event" },
  );
  const del = useMutation(() => endpoints.schedule.delete(event!.id), { invalidate: [['schedule']], success: 'Event deleted', error: "Couldn't delete the event" });

  const submit = async () => {
    setSubmitted(true);
    if (titleError || endError || save.isPending) return;
    if ((await save.mutate()).ok) onClose();
  };
  const remove = async () => {
    if (!event) return;
    if (await confirm({ title: `Delete “${event.title}”?`, message: 'This removes the event from every week. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' }) && (await del.mutate()).ok) onClose();
  };
  const busy = save.isPending || del.isPending;

  return (
    <Dialog
      open
      title={event ? 'Edit event' : 'Add event'}
      description="Events repeat every week on the chosen day."
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          {event && <Button variant="danger" onClick={() => void remove()} disabled={busy}>Delete</Button>}
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => void submit()}>{event ? 'Save changes' : 'Add event'}</Button>
        </>
      )}
    >
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Event title" error={submitted ? titleError : undefined}><Input aria-required="true" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Day">
          <Select value={dow} onChange={(e) => setDow(e.target.value)}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </Select>
        </Field>
        <div className="qc-form-grid">
          <Field label="Start time"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="End time" error={submitted ? endError : undefined}><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};

interface Props {
  view?: ViewMode;
}

/** Weekly planner: recurring weekly events plus quests and missions by due date, week or month view. */
export const WeeklyCalendar = ({ view: viewProp }: Props = {}) => {
  const schedule = useRequest(['schedule'], () => endpoints.schedule.list());
  const calendar = useRequest(['quest-centre', 'calendar'], () => endpoints.questCentre.calendar());
  const quests = useQuests();
  const missions = useMissions();
  const [view, setView] = useState<ViewMode>(viewProp ?? 'week');
  const [weekStart, setWeekStart] = useState(() => mondayOf(new Date()));
  const [monthOffset, setMonthOffset] = useState(0);
  const [dialog, setDialog] = useState<{ event: ScheduleEvent | null; day: number } | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropDay, setDropDay] = useState<number | null>(null);

  const move = useMutation((v: { id: number; day: number }) => endpoints.schedule.update(v.id, { day_of_week: v.day }), {
    invalidate: [['schedule']], success: 'Event moved', error: "Couldn't move the event",
  });

  // Quests: the quest-centre calendar is the authoritative overlay; the plain list is the fallback.
  const dues = useMemo<Due[]>(() => {
    const fromCalendar = (calendar.data?.quests_by_date ?? []).flatMap((g) => g.quests.map((q): Due => ({ key: `quest-${q.id}`, kind: 'quest', title: q.title, date: g.date.slice(0, 10) })));
    const fromList = (quests.data ?? []).filter((q) => q.due_date && q.status !== 'Completed').map((q): Due => ({ key: `quest-${q.id}`, kind: 'quest', title: q.title, date: q.due_date!.slice(0, 10) }));
    const m = (missions.data ?? []).filter((x) => x.due_date && x.status !== 'Completed').map((x): Due => ({ key: `mission-${x.id}`, kind: 'mission', title: x.title, date: x.due_date!.slice(0, 10) }));
    return [...(fromCalendar.length > 0 ? fromCalendar : fromList), ...m];
  }, [calendar.data, quests.data, missions.data]);
  const overlayFailed = [calendar, quests, missions].some((r) => r.status === 'error');

  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const monthStart = useMemo(() => startOfMonth(addMonths(new Date(), monthOffset)), [monthOffset]);
  const monthCells = useMemo(() => {
    const days = eachDayOfInterval({ start: monthStart, end: endOfMonth(monthStart) });
    const lead = getDay(monthStart) === 0 ? 6 : getDay(monthStart) - 1;
    return [...Array<null>(lead).fill(null), ...days];
  }, [monthStart]);

  const dueOn = (date: Date) => dues.filter((d) => d.date === dayKey(date));
  const reload = () => { schedule.reload(); calendar.reload(); quests.reload(); missions.reload(); };

  const drop = (day: number) => {
    setDropDay(null);
    const id = dragId;
    setDragId(null);
    const ev = schedule.data?.find((e) => e.id === id);
    if (ev && ev.day_of_week !== day) void move.mutate({ id: ev.id, day });
  };

  const rangeLabel = view === 'week' ? `${format(weekDays[0], 'd MMM')} – ${format(weekDays[6], 'd MMM yyyy')}` : format(monthStart, 'MMMM yyyy');
  const back = () => (view === 'week' ? setWeekStart((w) => addDays(w, -7)) : setMonthOffset((o) => o - 1));
  const forward = () => (view === 'week' ? setWeekStart((w) => addDays(w, 7)) : setMonthOffset((o) => o + 1));
  const today = () => { setWeekStart(mondayOf(new Date())); setMonthOffset(0); };
  const weekHasItems = (schedule.data?.length ?? 0) > 0 || weekDays.some((d) => dueOn(d).length > 0);

  return (
    <section className="qc-card" aria-label="Weekly planner">
      <div className="qc-cal-head">
        <Tabs label="Calendar view" value={view} onChange={(v) => setView(v as ViewMode)} items={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} />
        <div className="qc-cal-nav">
          <IconButton aria-label={view === 'week' ? 'Previous week' : 'Previous month'} variant="secondary" size="sm" onClick={back}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
          <span className="qc-cal-range" role="status" aria-live="polite">{rangeLabel}</span>
          <IconButton aria-label={view === 'week' ? 'Next week' : 'Next month'} variant="secondary" size="sm" onClick={forward}><ChevronRight size={16} aria-hidden="true" /></IconButton>
          <Button variant="secondary" size="sm" onClick={today}>Today</Button>
          {view === 'week' && <Button variant="secondary" size="sm" leadingIcon={<Plus size={14} aria-hidden="true" />} onClick={() => setDialog({ event: null, day: dowOf(new Date()) })}>Add event</Button>}
          <Link to="/calendar" className="app-link-button">Open in Calendar</Link>
        </div>
      </div>

      {overlayFailed && (
        <p role="status" className="qc-note">Quests and missions could not be loaded, so only your events are shown. <button type="button" className="app-link-button" onClick={reload}>Retry</button></p>
      )}
      <div className="qc-legend" aria-label="Legend">
        <span className="is-quest">Quest due</span><span className="is-mission">Mission due</span><span className="is-schedule">Weekly event</span>
      </div>

      <PageState request={schedule} what="schedule" isEmpty={() => false}>
        {(events) => view === 'week' ? (
          <>
            <ol className="qc-week" aria-label="This week">
              {weekDays.map((date, i) => {
                const own = events.filter((e) => e.day_of_week === i).sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
                const due = dueOn(date);
                return (
                  <li
                    key={dayKey(date)}
                    className={`qc-day${isToday(date) ? ' is-today' : ''}${dropDay === i ? ' is-drop' : ''}`}
                    onDragOver={(e) => { if (dragId !== null) { e.preventDefault(); setDropDay(i); } }}
                    onDragLeave={() => setDropDay((d) => (d === i ? null : d))}
                    onDrop={(e) => { e.preventDefault(); drop(i); }}
                  >
                    <div className="qc-day-head">
                      <span>{SHORT[i]} {date.getDate()}{isToday(date) && <> <Badge tone="primary">Today</Badge></>}</span>
                      <IconButton aria-label={`Add event on ${DAYS[i]} ${format(date, 'd MMMM')}`} size="sm" onClick={() => setDialog({ event: null, day: i })}><Plus size={14} aria-hidden="true" /></IconButton>
                    </div>
                    <ul className="qc-day-events">
                      {own.map((ev) => (
                        <li key={`s-${ev.id}`} className="qc-event is-schedule" draggable onDragStart={(e) => { setDragId(ev.id); e.dataTransfer.setData('text/plain', String(ev.id)); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { setDragId(null); setDropDay(null); }}>
                          {ev.start_time && <span className="qc-event-time">{ev.start_time.slice(0, 5)}{ev.end_time ? `–${ev.end_time.slice(0, 5)}` : ''}</span>}
                          <button type="button" className="qc-event-btn" aria-label={`Edit event: ${ev.title}`} onClick={() => setDialog({ event: ev, day: i })}>{ev.title}</button>
                        </li>
                      ))}
                      {due.map((d) => (
                        <li key={d.key} className={`qc-event is-${d.kind}`}>
                          <span className="qc-event-kind">{d.kind === 'quest' ? 'Quest due' : 'Mission due'}</span>
                          <Link className="qc-event-title" to={`/quest-centre?tab=${d.kind === 'quest' ? 'quests' : 'missions'}`}>{d.title}</Link>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ol>
            {!weekHasItems && <p className="qc-note">Nothing scheduled yet. Use + on a day to add a weekly event; quests and missions with due dates appear here.</p>}
          </>
        ) : (
          <div className="qc-month-grid">
            {SHORT.map((d) => <div key={d} className="qc-month-dow">{d}</div>)}
            {monthCells.map((date, i) => {
              if (!date) return <div key={`pad-${i}`} className="qc-month-cell is-pad" aria-hidden="true" />;
              const due = dueOn(date);
              return (
                <button
                  key={dayKey(date)}
                  type="button"
                  className={`qc-month-cell${isToday(date) ? ' is-today' : ''}`}
                  aria-label={`${format(date, 'EEEE d MMMM')}: ${due.length} due. Open this week`}
                  onClick={() => { setView('week'); setWeekStart(mondayOf(date)); }}
                >
                  <span className="qc-month-num">{date.getDate()}</span>
                  {due.slice(0, 2).map((d) => <span key={d.key} className="qc-event-title">{d.title}</span>)}
                  {due.length > 2 && <span className="qc-month-count">+{due.length - 2} more</span>}
                </button>
              );
            })}
          </div>
        )}
      </PageState>

      {dialog && <EventDialog event={dialog.event} day={dialog.day} onClose={() => setDialog(null)} />}
    </section>
  );
};
