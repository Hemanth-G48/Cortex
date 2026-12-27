import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Checkbox, DateInput, Dialog, Field, IconButton, Input, LoadingState, SectionHeader, Select, Skeleton, StatCard, useConfirm } from '../design/ui';
import { ArrowDown, ArrowUp, Trash2 } from '../design/icons';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { HabitLog } from '../services/api';
import { useHabits } from '../components/habits/habitData';
import '../components/habits/habits.css';

interface EditingLog { id: number; habit_id: number; date: string; count: number; completed: boolean }

const formatDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** Newest day first; within a day the saved drag order wins (sort_order), then the log id. */
const sortLogs = (l: HabitLog[]) =>
  [...l].sort((a, b) => b.date.localeCompare(a.date) || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id);

const LogsSkeleton = () => (
  <div className="hb-page" aria-busy="true">
    <LoadingState label="Loading habits…" compact />
    <div className="hb-panel hb-skeleton-rows">{[0, 1, 2].map((i) => <Skeleton key={i} height="2.5rem" />)}</div>
  </div>
);

/** Logs tab: every day a habit was logged; edit a day, delete it, or reorder entries within a day. */
export const HabitLogs = () => {
  const habits = useHabits();
  const [params] = useSearchParams();
  const [picked, setPicked] = useState<number | null>(null);
  const wanted = Number(params.get('habit')) || null;

  return (
    <div className="hb-page">
      <PageState
        request={habits}
        what="habits"
        skeleton={<LogsSkeleton />}
        empty={{ title: 'No habits yet', description: 'Create a habit on the Today tab, then its log history shows up here.' }}
      >
        {(list) => {
          const selectedId = list.find((h) => h.id === picked)?.id ?? list.find((h) => h.id === wanted)?.id ?? list[0]?.id ?? null;
          const selected = list.find((h) => h.id === selectedId) ?? null;
          return (
            <>
              <div className="hb-toolbar">
                <Field label="Habit" className="hb-picker">
                  <Select aria-label="Select habit" value={selectedId ?? ''} onChange={(e) => setPicked(Number(e.target.value))}>
                    {list.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </Select>
                </Field>
              </div>
              {selected && <LogsFor key={selected.id} habitId={selected.id} habitName={selected.name} streak={selected.current_streak} />}
            </>
          );
        }}
      </PageState>
    </div>
  );
};

interface LogsForProps { habitId: number; habitName: string; streak: number }

const LogsFor = ({ habitId, habitName, streak }: LogsForProps) => {
  const confirm = useConfirm();
  const logsKey = ['habits', habitId, 'logs'];
  const logs = useRequest<HabitLog[]>(logsKey, () => endpoints.habits.logs(habitId).then(sortLogs));
  const stats = useRequest(['habits', habitId, 'stats'], () => endpoints.habits.stats(habitId));
  const [editing, setEditing] = useState<EditingLog | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);

  const refresh = [['habits']];
  const save = useMutation(
    (e: EditingLog) => endpoints.habits.updateLog(e.id, { habit_id: e.habit_id, date: e.date, count: e.count, completed: e.completed }),
    { invalidate: refresh, success: 'Log updated', error: "Couldn't update the log" },
  );
  const del = useMutation((log: HabitLog) => endpoints.habits.deleteLog(log.id), {
    invalidate: refresh,
    success: 'Log deleted',
    error: "Couldn't delete the log",
  });
  const reorder = useMutation((v: { ids: number[]; day: string }) => endpoints.habits.reorder(v.ids), {
    invalidate: refresh,
    error: "Couldn't save the new order",
    optimistic: {
      key: logsKey,
      update: (prev: HabitLog[], v: { ids: number[]; day: string }) =>
        sortLogs(prev.map((l) => (l.date === v.day ? { ...l, sort_order: v.ids.indexOf(l.id) } : l))),
    },
  });

  const list = useMemo(() => logs.data ?? [], [logs.data]);
  const byDay = useMemo(() => {
    const m = new Map<string, HabitLog[]>();
    for (const l of list) m.set(l.date, [...(m.get(l.date) ?? []), l]);
    return m;
  }, [list]);

  const persist = (day: string, ordered: HabitLog[]) => void reorder.mutate({ day, ids: ordered.map((l) => l.id) });

  const move = (log: HabitLog, offset: -1 | 1) => {
    const day = [...(byDay.get(log.date) ?? [])];
    const from = day.indexOf(log);
    const to = from + offset;
    if (to < 0 || to >= day.length) return;
    day.splice(to, 0, day.splice(from, 1)[0]);
    persist(log.date, day);
  };

  const drop = (target: HabitLog) => {
    const fromId = dragId;
    setDragId(null);
    setOverId(null);
    const from = list.find((l) => l.id === fromId);
    // The backend orders logs within a day, so a cross-day drop is ignored.
    if (!from || from.id === target.id || from.date !== target.date) return;
    const day = [...(byDay.get(target.date) ?? [])];
    day.splice(day.indexOf(from), 1);
    day.splice(day.indexOf(target), 0, from);
    persist(target.date, day);
  };

  const remove = async (log: HabitLog) => {
    const ok = await confirm({
      title: `Delete the ${formatDate(log.date)} log?`,
      message: `This removes that entry from ${habitName}'s history and may change its streak.`,
      confirmLabel: 'Delete log',
      tone: 'danger',
    });
    if (ok) void del.mutate(log);
  };

  const submitEdit = async () => {
    if (!editing || !editing.date || save.isPending) return;
    const res = await save.mutate(editing);
    if (res.ok) setEditing(null);
  };

  return (
    <>
      <div className="hb-stats">
        {stats.data ? (
          <>
            <StatCard label="Records this month" value={stats.data.records_this_month} />
            <StatCard label="Days missed" value={stats.data.days_missed} />
            <StatCard label="Current streak" value={`${streak}d`} />
            {stats.data.is_new_record && <StatCard label="Status" value="New record" />}
          </>
        ) : (
          <>
            <StatCard label="Records this month" value={stats.status === 'error' ? 'Not available' : ''} loading={stats.status !== 'error'} />
            <StatCard label="Current streak" value={`${streak}d`} />
          </>
        )}
      </div>

      <section className="hb-panel hb-panel-flush hb-logs" aria-label={`Log history for ${habitName}`}>
        <div className="hb-logs-head">
          <SectionHeader level={2} title={`Log history · ${habitName}`} />
          <span className="hb-logs-count">{list.length} {list.length === 1 ? 'entry' : 'entries'}</span>
        </div>
        <PageState
          request={logs}
          what="logs"
          skeleton={<div className="hb-skeleton-rows hb-panel">{[0, 1, 2].map((i) => <Skeleton key={i} height="2rem" />)}</div>}
          empty={{ title: 'No logs for this habit yet', description: 'Log it from the Today tab and each day shows up here.' }}
        >
          {() => (
            <>
              <div className="ds-table-wrap">
                <table className="ds-table ds-table-comfortable">
                  <caption className="ds-sr-only">{`Log history for ${habitName}`}</caption>
                  <thead>
                    <tr>
                      <th scope="col"><span className="ds-sr-only">Drag handle</span></th>
                      <th scope="col">Date</th>
                      <th scope="col">Count</th>
                      <th scope="col">Completed</th>
                      <th scope="col" className="hb-th-end">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((log) => {
                      const day = byDay.get(log.date) ?? [];
                      const label = formatDate(log.date);
                      return (
                        <tr
                          key={log.id}
                          className={`hb-logrow${dragId === log.id ? ' is-dragging' : ''}${overId === log.id && dragId !== log.id ? ' is-over' : ''}`}
                          draggable
                          onDragStart={() => setDragId(log.id)}
                          onDragOver={(e) => { e.preventDefault(); setOverId(log.id); }}
                          onDragLeave={() => setOverId((cur) => (cur === log.id ? null : cur))}
                          onDrop={(e) => { e.preventDefault(); drop(log); }}
                          onDragEnd={() => { setDragId(null); setOverId(null); }}
                        >
                          <td className="hb-handle" aria-hidden="true">⋮⋮</td>
                          <td>{label}</td>
                          <td>{log.count}</td>
                          <td>
                            <Badge tone={log.completed ? 'success' : 'neutral'} icon={false}>{log.completed ? 'Completed' : 'Not completed'}</Badge>
                          </td>
                          <td>
                            <div className="hb-logactions">
                              <IconButton aria-label={`Move up ${label} log`} disabled={day[0] === log || reorder.isPending} onClick={() => move(log, -1)}>
                                <ArrowUp size={14} aria-hidden="true" />
                              </IconButton>
                              <IconButton aria-label={`Move down ${label} log`} disabled={day.at(-1) === log || reorder.isPending} onClick={() => move(log, 1)}>
                                <ArrowDown size={14} aria-hidden="true" />
                              </IconButton>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Edit log ${label}`}
                                onClick={() => setEditing({ id: log.id, habit_id: log.habit_id, date: log.date, count: log.count, completed: log.completed })}
                              >
                                Edit
                              </Button>
                              <IconButton aria-label={`Delete log ${label}`} title="Delete log" onClick={() => void remove(log)}>
                                <Trash2 size={14} aria-hidden="true" />
                              </IconButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="hb-hint">Drag a row, or use the arrows, to reorder entries within the same day.</p>
            </>
          )}
        </PageState>
      </section>

      {editing && (
        <Dialog
          open
          title="Edit log"
          description={`${habitName} · ${formatDate(editing.date)}`}
          onClose={() => setEditing(null)}
          busy={save.isPending}
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={save.isPending}>Cancel</Button>
              <Button variant="primary" onClick={() => void submitEdit()} loading={save.isPending} disabled={!editing.date}>Save</Button>
            </>
          }
        >
          <form className="hb-form" onSubmit={(e) => { e.preventDefault(); void submitEdit(); }} noValidate>
            <div className="hb-form-grid">
              <Field label="Date" error={editing.date ? undefined : 'Pick a date.'}>
                <DateInput value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} />
              </Field>
              <Field label="Count">
                <Input type="number" min={0} value={editing.count} onChange={(e) => setEditing({ ...editing, count: Math.max(0, Number(e.target.value) || 0) })} />
              </Field>
            </div>
            <Checkbox label="Completed" checked={editing.completed} onChange={(e) => setEditing({ ...editing, completed: e.target.checked })} />
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>
        </Dialog>
      )}
    </>
  );
};
