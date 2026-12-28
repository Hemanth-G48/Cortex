import { useState } from 'react';
import { Button, IconButton, SectionHeader, Skeleton, StatCard, Table, useConfirm, type Column } from '../design/ui';
import { Minus, Plus, Trash2 } from '../design/icons';
import { PageState } from '../app/PageState';
import { usePageActions } from '../app/pageContext';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { FitnessGoal, Workout } from '../services/api';
import { useFitnessGoals, useWorkouts } from '../hooks/useFitnessHubData';
import { FitnessViewSwitch } from '../components/fitnesshub/FitnessViewSwitch';
import { LogWorkoutDialog, NewGoalDialog } from '../components/fitnesshub/WorkoutDialogs';
import '../components/fitnesshub/fitnessHub.css';

const columnsFor = (onDelete: (w: Workout) => void): Column<Workout>[] => [
  { id: 'date', header: 'Date', cell: (w) => w.date },
  { id: 'type', header: 'Type', cell: (w) => w.type },
  { id: 'duration', header: 'Duration', numeric: true, cell: (w) => `${w.duration_minutes} min` },
  { id: 'calories', header: 'Calories', numeric: true, cell: (w) => w.calories ?? '—' },
  {
    id: 'actions',
    header: <span className="ds-sr-only">Actions</span>,
    align: 'end',
    cell: (w) => <IconButton size="sm" aria-label={`Delete ${w.type} workout on ${w.date}`} onClick={() => onDelete(w)}><Trash2 size={14} /></IconButton>,
  },
];

const GoalCard = ({ goal, onStep }: { goal: FitnessGoal; onStep: (g: FitnessGoal, next: number) => void }) => {
  const pct = goal.target > 0 ? Math.round((goal.current / goal.target) * 100) : 0;
  return (
    <li className="fh-panel fh-goal">
      <h3 className="ds-title-card">{goal.name}</h3>
      <p className="fh-muted">{goal.current} / {goal.target} {goal.unit ?? ''}</p>
      <progress className="fh-progress" max={100} value={Math.min(100, pct)} aria-label={`${goal.name} progress`} />
      <div className="fh-goal-foot">
        <span className="fh-muted ds-tabular">{pct}%</span>
        <span className="fh-goal-step">
          <IconButton size="sm" variant="secondary" aria-label={`Decrease progress for ${goal.name}`} disabled={goal.current <= 0} onClick={() => onStep(goal, goal.current - 1)}><Minus size={14} /></IconButton>
          <IconButton size="sm" variant="secondary" aria-label={`Increase progress for ${goal.name}`} disabled={goal.current >= goal.target} onClick={() => onStep(goal, goal.current + 1)}><Plus size={14} /></IconButton>
        </span>
      </div>
    </li>
  );
};

/** Workouts view of the Fitness tab: log a workout, track numeric goals, browse the history. */
export const Fitness = () => {
  const workouts = useWorkouts();
  const goals = useFitnessGoals();
  const [dialog, setDialog] = useState<'workout' | 'goal' | null>(null);
  const confirm = useConfirm();
  // The API has no workout update (CR-H2-3), so there is no Edit; delete is confirmed and can be undone by logging it again.
  const remove = useMutation((w: Workout) => endpoints.fitness.deleteWorkout(w.id), {
    invalidate: [['fitness']],
    success: (_r, w) => `Deleted the ${w.type} workout`,
    error: "Couldn't delete the workout",
    undo: (_r, w) => endpoints.fitness.createWorkout({ date: w.date, type: w.type, duration_minutes: w.duration_minutes, calories: w.calories }),
  });
  const askDelete = async (w: Workout) => {
    const ok = await confirm({ title: `Delete the ${w.type} workout?`, message: `The ${w.date} entry leaves your history and totals. You can undo right after.`, confirmLabel: 'Delete', tone: 'danger' });
    if (ok) void remove.mutate(w);
  };

  usePageActions(
    <>
      <Button variant="secondary" onClick={() => setDialog('goal')}>New goal</Button>
      <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setDialog('workout')}>Log workout</Button>
    </>,
  );

  // The API replaces the whole goal: refetch so the PUT carries the stored copy, not this page's snapshot.
  const step = useMutation(
    async ({ goal, next }: { goal: FitnessGoal; next: number }) => {
      const fresh = (await endpoints.fitness.goals()).find((x) => x.id === goal.id);
      if (!fresh) throw new Error('This goal no longer exists.');
      return endpoints.fitness.updateGoal(goal.id, { name: fresh.name, target: fresh.target, unit: fresh.unit, current: Math.max(0, Math.min(next, goal.target)) });
    },
    { invalidate: [['fitness', 'goals']], error: "Couldn't update progress" },
  );

  const rows = workouts.data ?? [];
  // A failed fetch shows a dash, never a zero that looks like real data.
  const tile = (v: number) => (workouts.status === 'ready' ? v : '—');

  return (
    <div className="fh-page">
      <FitnessViewSwitch view="workouts" />
      <div className="fh-stats">
        <StatCard label="Workouts" value={tile(rows.length)} />
        <StatCard label="Total minutes" value={tile(rows.reduce((s, w) => s + w.duration_minutes, 0))} />
        <StatCard label="Calories burned" value={tile(rows.reduce((s, w) => s + (w.calories ?? 0), 0))} />
      </div>

      <section aria-label="Fitness goals">
        <SectionHeader title="Fitness goals" level={2} />
        <PageState
          request={goals}
          what="your goals"
          skeleton={<Skeleton height="7rem" />}
          empty={{ title: 'No fitness goals yet', description: 'Set a goal to track your progress over time.', action: <Button variant="primary" onClick={() => setDialog('goal')}>New goal</Button> }}
        >
          {(list) => (
            <ul className="fh-goal-grid">
              {list.map((g) => <GoalCard key={g.id} goal={g} onStep={(goal, next) => void step.mutate({ goal, next })} />)}
            </ul>
          )}
        </PageState>
      </section>

      <section aria-label="Workout history">
        <SectionHeader title="Workout history" level={2} />
        <PageState
          request={workouts}
          what="your workouts"
          skeleton={<Skeleton height="10rem" />}
          isEmpty={(w) => w.length === 0}
          empty={{ title: 'No workouts yet', description: 'Log your first workout to start tracking.', action: <Button variant="primary" onClick={() => setDialog('workout')}>Log workout</Button> }}
        >
          {(list) => <div className="fh-panel fh-flush"><Table caption="Workout history" columns={columnsFor((w) => void askDelete(w))} rows={list} rowKey={(w) => w.id} /></div>}
        </PageState>
      </section>
      {dialog === 'workout' && <LogWorkoutDialog onClose={() => setDialog(null)} />}
      {dialog === 'goal' && <NewGoalDialog onClose={() => setDialog(null)} />}
    </div>
  );
};
