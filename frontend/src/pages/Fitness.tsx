import { useEffect, useState, useCallback } from 'react';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import { SkeletonCard, SkeletonTable } from '../components/shared/Skeleton';
import { EmptyState } from '../components/shared/EmptyState';
import { localIso } from '../utils/localDate';
import type { Workout, FitnessGoal } from '../services/api';

export const Fitness = () => {
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [goals, setGoals] = useState<FitnessGoal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showWorkout, setShowWorkout] = useState(false);
  const [showGoal, setShowGoal] = useState(false);
  // Number fields stay as text until submit so blank or invalid input is rejected, not coerced.
  const [workoutsFailed, setWorkoutsFailed] = useState(false);
  const [goalsFailed, setGoalsFailed] = useState(false);
  // Local day, not UTC: toISOString() gives yesterday's date before 05:30 IST.
  const [workoutForm, setWorkoutForm] = useState({ date: localIso(), type: 'cardio', duration_minutes: '30', calories: '' });
  const [goalForm, setGoalForm] = useState({ name: '', target: '10', unit: 'km', current: '0' });
  const [workoutError, setWorkoutError] = useState<string | null>(null);
  const [goalError, setGoalError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      endpoints.fitness.workouts().catch(() => null),
      endpoints.fitness.goals().catch(() => null),
    ]).then(([w, g]) => {
      // Defect #33 fix: surface failures when both fetches fail.
      if (w === null && g === null) {
        // Both failed: mark both sections as failed so they never read as "no workouts" or "no goals".
        setWorkoutsFailed(true);
        setGoalsFailed(true);
        setError('Could not load fitness data — is the backend running?');
        return;
      }
      setWorkoutsFailed(w === null);
      setGoalsFailed(g === null);
      setWorkouts(w ?? []);
      setGoals(g ?? []);
    }).finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  // Whole number at or above `min`, otherwise null.
  const wholeAtLeast = (text: string, min: number) => {
    const n = Number(text);
    return Number.isInteger(n) && n >= min ? n : null;
  };

  // Defect #31 fix: workout logging from this page.
  const handleWorkout = async () => {
    const duration = wholeAtLeast(workoutForm.duration_minutes, 1);
    if (duration === null) {
      setWorkoutError('Minutes must be a whole number above 0.');
      return;
    }
    // Calories are optional: blank means not recorded. Required and optional fields are a default (default applied by the orchestrator, owner not yet decided).
    const caloriesBlank = workoutForm.calories.trim() === '';
    const calories = caloriesBlank ? null : wholeAtLeast(workoutForm.calories, 0);
    if (!caloriesBlank && calories === null) {
      setWorkoutError('Calories must be a whole number, 0 or more.');
      return;
    }
    setWorkoutError(null);
    try {
      await endpoints.fitness.createWorkout({
        date: workoutForm.date,
        type: workoutForm.type,
        duration_minutes: duration,
        calories,
      });
      setWorkoutForm({ date: localIso(), type: 'cardio', duration_minutes: '30', calories: '' });
      setShowWorkout(false);
      load();
    } catch {
      setError('Could not log the workout');
    }
  };

  // Defect #32 fix: goal creation from this page.
  const handleGoal = async () => {
    if (!goalForm.name.trim()) return;
    const target = wholeAtLeast(goalForm.target, 1);
    if (target === null) {
      setGoalError('Target must be a whole number above 0.');
      return;
    }
    const current = wholeAtLeast(goalForm.current, 0);
    if (current === null) {
      setGoalError('Current must be a whole number, 0 or more.');
      return;
    }
    setGoalError(null);
    try {
      await endpoints.fitness.createGoal({
        name: goalForm.name.trim(),
        target,
        unit: goalForm.unit,
        current,
      });
      setGoalForm({ name: '', target: '10', unit: 'km', current: '0' });
      setShowGoal(false);
      load();
    } catch {
      setError('Could not create the goal');
    }
  };

  // Defect #85 fix: update goal progress.
  const updateGoalProgress = (g: FitnessGoal, current: number) => {
    // The API replaces the whole goal: refetch so the PUT carries the stored copy, not the page snapshot.
    endpoints.fitness.goals()
      .then((rows) => {
        const fresh = rows.find((x) => x.id === g.id);
        if (!fresh) throw new Error('goal not found');
        return endpoints.fitness.updateGoal(g.id, { ...fresh, current: Math.max(0, Math.min(current, g.target)) });
      })
      .then(load)
      .catch(() => setError('Could not update goal progress'));
  };

  const totalMinutes = workouts.reduce((s, w) => s + w.duration_minutes, 0);
  const totalCalories = workouts.reduce((s, w) => s + (w.calories ?? 0), 0);
  // A failed fetch shows a dash, never a zero that looks like real data.
  const tile = (v: number) => (workoutsFailed ? '—' : v);

  return (
    <div>
      <Header title="Fitness Hub" />
      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1rem' }}>
        <button type="button" className="btn btn-primary" onClick={() => setShowWorkout(!showWorkout)}>
          {showWorkout ? '− Cancel' : '+ Log Workout'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setShowGoal(!showGoal)}>
          {showGoal ? '− Cancel' : '+ New Goal'}
        </button>
      </div>

      {showWorkout && (
        <div className="card" style={{ marginBottom: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <input type="date" aria-label="Workout date" value={workoutForm.date} onChange={(e) => setWorkoutForm({ ...workoutForm, date: e.target.value })} style={{ width: 170 }} />
            <select aria-label="Workout type" value={workoutForm.type} onChange={(e) => setWorkoutForm({ ...workoutForm, type: e.target.value })} style={{ width: 'auto' }}>
              <option>cardio</option><option>strength</option><option>flexibility</option><option>sports</option>
            </select>
            <input type="number" aria-label="Workout minutes" placeholder="Minutes" value={workoutForm.duration_minutes} onChange={(e) => setWorkoutForm({ ...workoutForm, duration_minutes: e.target.value })} style={{ width: 110 }} />
            <input type="number" aria-label="Workout calories" placeholder="Calories" value={workoutForm.calories} onChange={(e) => setWorkoutForm({ ...workoutForm, calories: e.target.value })} style={{ width: 110 }} />
            <button type="button" className="btn btn-primary" onClick={() => void handleWorkout()}>Log</button>
          </div>
          {workoutError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '0.8rem' }}>⚠ {workoutError}</div>}
        </div>
      )}

      {showGoal && (
        <div className="card" style={{ marginBottom: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <input aria-label="Goal name" placeholder="Goal name (e.g. Run 50km this month)" value={goalForm.name} onChange={(e) => setGoalForm({ ...goalForm, name: e.target.value })} />
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <input type="number" aria-label="Goal target" placeholder="Target" value={goalForm.target} onChange={(e) => setGoalForm({ ...goalForm, target: e.target.value })} style={{ width: 110 }} />
            <input aria-label="Goal unit" placeholder="Unit" value={goalForm.unit} onChange={(e) => setGoalForm({ ...goalForm, unit: e.target.value })} style={{ width: 90 }} />
            <input type="number" aria-label="Goal current" placeholder="Current" value={goalForm.current} onChange={(e) => setGoalForm({ ...goalForm, current: e.target.value })} style={{ width: 110 }} />
            <button type="button" className="btn btn-primary" onClick={() => void handleGoal()} disabled={!goalForm.name.trim()}>Create</button>
          </div>
          {goalError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '0.8rem' }}>⚠ {goalError}</div>}
        </div>
      )}

      {error && (
        <div className="card" style={{ marginBottom: '1rem', borderColor: 'var(--danger)' }}>
          <div style={{ color: 'var(--danger)', marginBottom: '0.5rem' }}>⚠ {error}</div>
          <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
        </div>
      )}

      <div className="stat-grid">
        <div className="stat-tile"><div className="label">Workouts</div><div className="value">{tile(workouts.length)}</div></div>
        <div className="stat-tile"><div className="label">Total Minutes</div><div className="value">{tile(totalMinutes)}</div></div>
        <div className="stat-tile"><div className="label">Calories Burned</div><div className="value">{tile(totalCalories)}</div></div>
      </div>
      <div className="page-section">
        <h2>Fitness Goals</h2>
        <div className="card-grid">
          {loading ? (
            <><SkeletonCard /><SkeletonCard /></>
          ) : goalsFailed ? (
            <p style={{ color: 'var(--danger)' }}>Could not load your goals. <button type="button" className="btn btn-ghost btn-sm" onClick={load}>Retry</button></p>
          ) : goals.length === 0 ? (
            <EmptyState
              icon="🏃"
              title="No fitness goals yet"
              message="Set a goal to track your progress over time."
              action={<button type="button" className="btn btn-primary" onClick={() => setShowGoal(true)}>+ New Goal</button>}
            />
          ) : goals.map((g) => (
            <div className="card" key={g.id}>
              <h3 style={{ marginBottom: '0.25rem' }}>{g.name}</h3>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
                {g.current} / {g.target} {g.unit ?? ''}
              </div>
              <div className="xp-bar" style={{ width: '100%', height: '8px' }}>
                <div className="xp-fill" style={{ width: `${Math.min(100, (g.current / g.target) * 100)}%`, height: '8px' }} />
              </div>
              <div style={{ textAlign: 'right', fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                {Math.round((g.current / g.target) * 100)}%
              </div>
              {/* Defect #85 fix: inline progress stepper. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>Update progress:</span>
                <div style={{ display: 'flex', gap: '0.25rem' }}>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => updateGoalProgress(g, g.current - 1)}
                    aria-label="Decrease progress"
                  >−</button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => updateGoalProgress(g, g.current + 1)}
                    aria-label="Increase progress"
                  >＋</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="page-section">
        <h2>Workout History</h2>
        <div className="card">
          {loading ? (
            <SkeletonTable rows={4} />
          ) : workoutsFailed ? (
            <p style={{ color: 'var(--danger)' }}>Could not load your workouts. <button type="button" className="btn btn-ghost btn-sm" onClick={load}>Retry</button></p>
          ) : workouts.length === 0 ? (
            <EmptyState icon="💪" title="No workouts yet" message="Log your first workout to start tracking." />
          ) : (
            <table className="data-table">
              <thead><tr><th>Date</th><th>Type</th><th>Duration</th><th>Calories</th></tr></thead>
              <tbody>
                {workouts.map((w) => (
                  <tr key={w.id}>
                    <td>{w.date}</td>
                    <td>{w.type}</td>
                    <td>{w.duration_minutes}min</td>
                    <td>{w.calories ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
