import { useState } from 'react';
import { Button, Dialog, Field, Input, Skeleton, useConfirm } from '../../design/ui';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { EisenhowerTask, Goal, LifePlannerEvent, Reminder, Task } from '../../services/api';
import { toIso } from '../../utils/vaultDates';
import { DailyLogWidget } from './DailyLogWidget';
import { RadarChartWidget, type LifeDimension } from './RadarChartWidget';
import { QuickTaskManager } from './QuickTaskManager';
import { LifeAreasGoals } from './LifeAreasGoals';
import { EisenhowerMatrixWidget } from './EisenhowerMatrixWidget';
import {
  EMPTY_MATRIX, combine, useDailyLogStats, useEventsToday, useGoals, useLifeAreas, useLifeSummary,
  useMatrix, useReminders, useTasks, useWeeklyReview,
} from './lifeData';
import './life.css';

const CardSkeleton = ({ height = '8rem' }: { height?: string }) => (
  <div className="lf-panel" aria-busy="true"><Skeleton height={height} /></div>
);

/** Today's focus log (rail). Failure shows Retry; nothing here posts on the user's behalf. */
export const DailyLogSection = () => {
  const request = combine(useLifeSummary(), useDailyLogStats());
  return (
    <PageState request={request} what="the daily log" skeleton={<CardSkeleton height="12rem" />}>
      {([summary, stats]) => <DailyLogWidget summary={summary} stats={stats} />}
    </PageState>
  );
};

/** Radar axes are live data only (defect #39): life-area progress plus the vault mastery of this week's weak topics. */
export const DimensionsSection = () => {
  const areas = useLifeAreas();
  // The weekly review only adds axes: if it fails the chart still shows the life areas.
  const review = useWeeklyReview();
  return (
    <PageState request={areas} isEmpty={() => false} what="life dimensions" skeleton={<CardSkeleton height="18rem" />}>
      {(list) => {
        const dimensions: LifeDimension[] = [
          ...list.map((a) => ({ label: a.name, value: a.progress_percent })),
          ...(review.data?.weak_topics ?? []).map((t) => ({ label: t.topic_name, value: t.score })),
        ];
        return <RadarChartWidget dimensions={dimensions} />;
      }}
    </PageState>
  );
};

/** Reminders, tasks and events: three checkboxes lists that write through; the three requests are independent of each other. */
export const QuickTasksSection = () => {
  const reminders = useReminders();
  const tasks = useTasks();
  const events = useEventsToday();
  const request = combine(combine(reminders, tasks), events);

  const toggleReminder = useMutation((r: Reminder) => endpoints.reminders.update(r.id, { is_completed: !r.is_completed }), {
    invalidate: [['reminders']],
    success: (_d, r) => (r.is_completed ? 'Reminder reopened' : 'Reminder done'),
    error: "Couldn't update the reminder",
  });
  const toggleTask = useMutation((t: Task) => endpoints.tasks.update(t.id, { status: t.status === 'Completed' ? 'Not started' : 'Completed' }), {
    invalidate: [['tasks'], ['eisenhower'], ['life-planner']],
    success: (_d, t) => (t.status === 'Completed' ? 'Task reopened' : 'Task completed'),
    error: "Couldn't update the task",
  });
  const toggleEvent = useMutation((e: LifePlannerEvent) => endpoints.events.update(e.id, { is_completed: !e.is_completed }), {
    invalidate: [['events']],
    success: (_d, e) => (e.is_completed ? 'Event reopened' : 'Event done'),
    error: "Couldn't update the event",
  });

  return (
    <PageState request={request} isEmpty={() => false} what="reminders and tasks" skeleton={<CardSkeleton />}>
      {([[r, t], e]) => (
        <QuickTaskManager
          reminders={r}
          todos={t}
          events={e}
          onToggleReminder={(x) => void toggleReminder.mutate(x)}
          onToggleTodo={(x) => void toggleTask.mutate(x)}
          onToggleEvent={(x) => void toggleEvent.mutate(x)}
        />
      )}
    </PageState>
  );
};

/** Quarterly goals. Completing one asks first: the server marks it done for good. */
export const GoalsSection = () => {
  const goals = useGoals();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<number | null>(null);
  const complete = useMutation((g: Goal) => endpoints.goals.complete(g.id), {
    invalidate: [['goals'], ['life-planner']],
    success: (_d, g) => `Achieved: ${g.title}`,
    error: "Couldn't mark the goal achieved",
  });
  const achieve = async (g: Goal) => {
    if (!(await confirm({ title: `Mark “${g.title}” achieved?`, message: 'The goal is marked completed and its progress is set to 100%.', confirmLabel: 'Mark achieved' }))) return;
    setBusy(g.id);
    await complete.mutate(g);
    setBusy(null);
  };
  return (
    <PageState request={goals} isEmpty={() => false} what="goals" skeleton={<CardSkeleton />}>
      {(list) => <LifeAreasGoals goals={list} onAchieve={(g) => void achieve(g)} busyId={busy} />}
    </PageState>
  );
};

/** Defect #66: completing from the matrix also writes the completion into today's vault daily note, best effort. */
export const MatrixSection = () => {
  const matrix = useMatrix();
  const complete = useMutation(
    async (t: EisenhowerTask) => {
      const done = await endpoints.eisenhower.completeTask(t.id);
      // Best effort: a vault without a reachable daily-life folder must not turn a finished task into an error.
      await endpoints.kb.dailyNotes.completeTask({ title: t.title, task_id: t.id, source: 'eisenhower' }).catch(() => undefined);
      return done;
    },
    { invalidate: [['eisenhower'], ['tasks'], ['life-planner']], success: (_d, t) => `Done: ${t.title}`, error: "Couldn't complete the task" },
  );
  return (
    <PageState request={matrix} isEmpty={() => false} what="the matrix" skeleton={<CardSkeleton height="14rem" />}>
      {(m) => <EisenhowerMatrixWidget matrix={m ?? EMPTY_MATRIX} onComplete={(t) => void complete.mutate(t)} />}
    </PageState>
  );
};

/** Opens from the page header. The minutes are the user's own: nothing is logged until they save. */
export const LogFocusDialog = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const [minutes, setMinutes] = useState('');
  const log = useMutation((m: number) => endpoints.dailyLogs.create({ user_id: 1, date: toIso(new Date()), time_focused: m, status: 'active' }), {
    invalidate: [['life-planner'], ['daily-logs']],
    success: (_d, m) => `Logged ${m} min focused today`,
    error: "Couldn't log today",
  });
  const value = Number(minutes);
  const invalid = minutes.trim() === '' || !Number.isFinite(value) || value < 0;
  const save = async () => {
    if (invalid || log.isPending) return;
    const res = await log.mutate(value);
    if (res.ok) { setMinutes(''); onClose(); }
  };
  return (
    <Dialog
      open={open}
      title="Log focus time"
      description="Add the minutes you focused today."
      onClose={onClose}
      busy={log.isPending}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={log.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} loading={log.isPending} disabled={invalid}>Save</Button>
        </>
      }
    >
      <form className="lf-form" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <Field label="Minutes focused today" help="Whole minutes, 0 or more.">
          <Input type="number" min={0} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} autoFocus />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
