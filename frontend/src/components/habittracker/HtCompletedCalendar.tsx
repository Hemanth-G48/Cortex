import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, IconButton, LoadingState, Tabs } from '../../design/ui';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from '../../design/icons';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { toIso } from '../../utils/vaultDates';
import { useHabitCalendar } from '../../hooks/useHabitTrackerData';
import type { HabitCalendarLog } from '../../services/api';

interface Props {
  type: 'good' | 'bad';
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Monday-based week start. */
const weekStartOf = (base: Date): Date => {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + (d.getDay() === 0 ? -6 : 1 - d.getDay()));
  return d;
};

const xpText = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n)}`;

/**
 * Completed Good / Bad habits calendar: 7 day columns of logs, a week / month toggle, an "uncompleted" filter,
 * drag-and-drop (or the arrow buttons) to reorder within a day, and a link to the full calendar.
 */
export const HtCompletedCalendar = ({ type }: Props) => {
  const good = type === 'good';
  const [view, setView] = useState<'week' | 'month'>('week');
  const [weekOffset, setWeekOffset] = useState(0);
  const [monthOffset, setMonthOffset] = useState(0);
  const [onlyUncompleted, setOnlyUncompleted] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);

  const weekStart = useMemo(() => {
    const base = new Date();
    base.setDate(base.getDate() + weekOffset * 7);
    return weekStartOf(base);
  }, [weekOffset]);
  const monthStart = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  }, [monthOffset]);

  const range = useMemo(() => {
    if (view === 'week') {
      const end = new Date(weekStart);
      end.setDate(weekStart.getDate() + 6);
      return { start: toIso(weekStart), end: toIso(end) };
    }
    return { start: toIso(monthStart), end: toIso(new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0)) };
  }, [view, weekStart, monthStart]);

  const calendar = useHabitCalendar(type, range.start, range.end);
  const reorder = useMutation((ids: number[]) => endpoints.habits.reorder(ids), {
    invalidate: [['habits', 'calendar']],
    error: "Couldn't save the new order",
  });

  const byDate = useMemo(() => new Map((calendar.data ?? []).map((d) => [d.date, d])), [calendar.data]);
  const logsOf = (day: string) => {
    const logs = byDate.get(day)?.logs ?? [];
    return onlyUncompleted ? logs.filter((l) => !l.completed) : logs;
  };
  const weekDates = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
  const monthCells = useMemo(() => {
    const firstDow = (monthStart.getDay() + 6) % 7;
    const total = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
    const cells: (Date | null)[] = Array.from({ length: firstDow }, () => null);
    for (let d = 1; d <= total; d++) cells.push(new Date(monthStart.getFullYear(), monthStart.getMonth(), d));
    return cells;
  }, [monthStart]);

  // The backend orders logs within a day, so a drop only counts inside the same day.
  const persist = (ordered: HabitCalendarLog[]) => void reorder.mutate(ordered.map((l) => l.id));
  const move = (day: string, log: HabitCalendarLog, offset: -1 | 1) => {
    const logs = [...logsOf(day)];
    const from = logs.findIndex((l) => l.id === log.id);
    const to = from + offset;
    if (to < 0 || to >= logs.length) return;
    logs.splice(to, 0, logs.splice(from, 1)[0]);
    persist(logs);
  };
  const drop = (day: string, target: HabitCalendarLog) => {
    const from = logsOf(day).find((l) => l.id === dragId);
    setDragId(null);
    setOverId(null);
    if (!from || from.id === target.id) return;
    const logs = logsOf(day).filter((l) => l.id !== from.id);
    logs.splice(logs.findIndex((l) => l.id === target.id), 0, from);
    persist(logs);
  };

  const item = (l: HabitCalendarLog, day: string, i: number, total: number, compact: boolean) => {
    const movable = !compact && !onlyUncompleted;
    return (
      <li
        key={l.id}
        className={`ht-cal-item${dragId === l.id ? ' is-dragging' : ''}${overId === l.id && dragId !== l.id ? ' is-over' : ''}`}
        draggable={movable}
        onDragStart={movable ? () => setDragId(l.id) : undefined}
        onDragOver={movable ? (e) => { e.preventDefault(); setOverId(l.id); } : undefined}
        onDragEnd={() => { setDragId(null); setOverId(null); }}
        onDrop={movable ? (e) => { e.preventDefault(); drop(day, l); } : undefined}
      >
        <span className="ht-cal-name" title={l.habit_name}>{l.habit_name}</span>
        {!compact && <span className="ht-cal-xp">{xpText(l.xp_change)}</span>}
        {movable && (
          <span className="ht-cal-move">
            <IconButton size="sm" aria-label={`Move ${l.habit_name} up`} disabled={i === 0 || reorder.isPending} onClick={() => move(day, l, -1)}>
              <ArrowUp size={14} aria-hidden="true" />
            </IconButton>
            <IconButton size="sm" aria-label={`Move ${l.habit_name} down`} disabled={i === total - 1 || reorder.isPending} onClick={() => move(day, l, 1)}>
              <ArrowDown size={14} aria-hidden="true" />
            </IconButton>
          </span>
        )}
      </li>
    );
  };

  const todayIso = toIso(new Date());
  const weekLabel = `${weekDates[0].getDate()} ${MONTH_NAMES[weekDates[0].getMonth()]} – ${weekDates[6].getDate()} ${MONTH_NAMES[weekDates[6].getMonth()]}`;
  const monthLabel = `${MONTH_NAMES[monthStart.getMonth()]} ${monthStart.getFullYear()}`;
  const step = (d: -1 | 1) => (view === 'week' ? setWeekOffset((o) => o + d) : setMonthOffset((o) => o + d));
  const word = view === 'week' ? 'week' : 'month';
  const title = `Completed ${good ? 'Good' : 'Bad'} Habits`;

  return (
    <section className="ht-card" aria-label={title}>
      <div className="ht-row-head">
        <h2 className="ds-title-card">{title}</h2>
        <div className="ht-cal-controls">
          <Tabs items={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} value={view} onChange={(v) => setView(v as 'week' | 'month')} label={`${title} view`} />
          <div className="ht-cal-nav">
            <IconButton size="sm" aria-label={`Previous ${word}`} onClick={() => step(-1)}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
            <span className="ht-cal-range" aria-live="polite">{view === 'week' ? weekLabel : monthLabel}</span>
            <IconButton size="sm" aria-label={`Next ${word}`} onClick={() => step(1)}><ChevronRight size={16} aria-hidden="true" /></IconButton>
          </div>
          <Checkbox label="Show only uncompleted" checked={onlyUncompleted} onChange={(e) => setOnlyUncompleted(e.target.checked)} />
          <Link to="/schedule" className="hb-link">Open in Calendar</Link>
        </div>
      </div>

      {calendar.status === 'loading' ? (
        <LoadingState label={`Loading the ${good ? 'good' : 'bad'} habit calendar…`} compact />
      ) : calendar.status === 'error' && calendar.data === undefined ? (
        <p role="alert" className="ht-empty">
          Couldn&apos;t load the calendar. <Button variant="ghost" size="sm" onClick={calendar.reload}>Retry</Button>
        </p>
      ) : view === 'week' ? (
        <div className="ht-cal-week">
          {weekDates.map((d) => {
            const key = toIso(d);
            const logs = logsOf(key);
            return (
              <div key={key} className={`ht-cal-day${key === todayIso ? ' is-today' : ''}`}>
                <h3 className="ht-cal-day-head">{DAY_NAMES[(d.getDay() + 6) % 7]} {d.getDate()}{key === todayIso && <span className="ds-sr-only"> (today)</span>}</h3>
                {logs.length === 0 ? <p className="ht-muted">—</p> : <ul className="ht-cal-list">{logs.map((l, i) => item(l, key, i, logs.length, false))}</ul>}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="ht-cal-month">
          {DAY_NAMES.map((n) => <div key={n} className="ht-cal-dow">{n}</div>)}
          {monthCells.map((d, i) => {
            if (!d) return <div key={`e${i}`} />;
            const key = toIso(d);
            const logs = logsOf(key);
            return (
              <div key={key} className={`ht-cal-day${key === todayIso ? ' is-today' : ''}`}>
                <span className="ht-cal-date">{d.getDate()}</span>
                <ul className="ht-cal-list">{logs.slice(0, 3).map((l, j) => item(l, key, j, logs.length, true))}</ul>
                {logs.length > 3 && <span className="ht-muted">+{logs.length - 3} more</span>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
