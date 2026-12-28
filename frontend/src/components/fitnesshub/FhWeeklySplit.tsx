import { useState } from 'react';
import { Badge, Button, Dialog, Field, Input, Select, SectionHeader, Tabs, type Tone } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { localIso } from '../../utils/localDate';
import { FITNESS_KEYS } from '../../hooks/useFitnessHubData';
import type { SplitDay, WeekActualDay, Workout } from '../../services/api';

interface Props {
  week1: SplitDay[];
  week2: SplitDay[];
  workouts: Workout[];
  onWorkoutLogged: () => void;
}

const SPLIT_TONE: Record<string, Tone> = { PUSH: 'info', PULL: 'warning', LEG: 'success', REST: 'neutral' };

/** Weekly split: Week 1 / Week 2 plan cards (what you planned), what was actually trained, and "Log Today's Workout". */
export const FhWeeklySplit = ({ week1, week2, workouts, onWorkoutLogged }: Props) => {
  const [week, setWeek] = useState<'1' | '2'>('1');
  const [showLog, setShowLog] = useState(false);
  const [type, setType] = useState('PUSH');
  const [duration, setDuration] = useState('45');
  const [calories, setCalories] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const today = localIso();

  // Defect #84: what was actually trained each day this week (plan + actuals). A failed lookup just draws no actuals.
  const actualsReq = useRequest(['fitness', 'week-actuals'], () => endpoints.fitness.weekActuals());
  const actuals: Record<number, WeekActualDay> = {};
  for (const d of actualsReq.data?.days ?? []) actuals[d.day_of_week] = d;

  const log = useMutation(
    () => endpoints.fitness.createWorkout({ date: today, type, duration_minutes: Number(duration), calories: calories.trim() === '' ? null : Number(calories) }),
    { invalidate: FITNESS_KEYS, success: 'Workout logged', error: "Couldn't log the workout" },
  );

  const durationError = Number.isInteger(Number(duration)) && Number(duration) >= 1 ? undefined : 'Minutes must be a whole number above 0.';
  const caloriesError = calories.trim() === '' || (Number.isInteger(Number(calories)) && Number(calories) >= 0) ? undefined : 'Calories must be a whole number, 0 or more.';
  const submit = async () => {
    if (log.isPending) return;
    setSubmitted(true);
    if (durationError || caloriesError) return;
    const res = await log.mutate();
    if (res.ok) { setShowLog(false); setSubmitted(false); onWorkoutLogged(); }
  };

  const days = week === '1' ? week1 : week2;
  const loggedToday = workouts.some((w) => w.date === today);

  return (
    <section className="fh-row" id="split" aria-label="Weekly split">
      <SectionHeader
        title="Weekly split"
        level={2}
        actions={<Button variant="primary" onClick={() => setShowLog(true)}>Log Today's Workout</Button>}
      />
      <Tabs
        label="Week"
        value={week}
        onChange={(id) => setWeek(id as '1' | '2')}
        items={[{ id: '1', label: 'Week 1' }, { id: '2', label: 'Week 2' }]}
      />
      {days.length === 0 ? (
        <p className="fh-muted">No split configured for Week {week} yet.</p>
      ) : (
        <ul className="fh-split-grid">
          {days.map((d) => {
            const actual = actuals[d.day_of_week];
            const didToday = actual?.logged && actual.date === today;
            return (
              <li key={d.day} className={`fh-day-card${loggedToday && actual?.date === today ? ' done' : ''}`}>
                <div className="fh-day-head">
                  <span className="fh-day-label">{d.day}</span>
                  <Badge tone={SPLIT_TONE[d.split_name.toUpperCase()] ?? 'neutral'} icon={false}>{d.split_name}</Badge>
                </div>
                <ul className="fh-day-exercises">
                  {d.exercises.slice(0, 5).map((ex) => <li key={ex}>{ex}</li>)}
                  {d.exercises.length === 0 && <li>Rest / recovery</li>}
                </ul>
                {actual && actual.workouts.length > 0 && (
                  <p className="fh-muted">Actual: {actual.workouts.map((w) => w.type).join(', ')}{actual.total_minutes > 0 ? ` · ${actual.total_minutes}m` : ''}</p>
                )}
                {actual?.vault_mentions && actual.workouts.length === 0 && <p className="fh-muted">A vault note mentions a workout.</p>}
                {didToday && <Badge tone="success">Logged today</Badge>}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={showLog}
        title="Log Today's Workout"
        description="Saved against today's date."
        onClose={() => setShowLog(false)}
        busy={log.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowLog(false)} disabled={log.isPending}>Cancel</Button>
            <Button variant="primary" onClick={() => void submit()} loading={log.isPending}>Save Workout</Button>
          </>
        }
      >
        <form className="fh-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <Field label="Workout type">
            <Select value={type} onChange={(e) => setType(e.target.value)} autoFocus>
              {['PUSH', 'PULL', 'LEG', 'Running', 'Cardio', 'Yoga'].map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Duration (minutes)" error={submitted ? durationError : undefined}>
            <Input type="number" min={1} value={duration} onChange={(e) => setDuration(e.target.value)} />
          </Field>
          <Field label="Calories (optional)" error={submitted ? caloriesError : undefined}>
            <Input type="number" min={0} value={calories} onChange={(e) => setCalories(e.target.value)} />
          </Field>
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </Dialog>
    </section>
  );
};
