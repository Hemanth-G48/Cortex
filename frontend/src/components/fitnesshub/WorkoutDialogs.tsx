import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { localIso } from '../../utils/localDate';
import { FITNESS_KEYS } from '../../hooks/useFitnessHubData';

/** Whole number at or above `min`, otherwise null (blank or invalid input is rejected, never coerced). */
const wholeAtLeast = (text: string, min: number) => {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= min ? n : null;
};

/** Log a workout on any date. Minutes are required; calories are optional (blank = not recorded). */
export const LogWorkoutDialog = ({ onClose }: { onClose: () => void }) => {
  // Local day, not UTC: toISOString() gives yesterday's date before 05:30 IST.
  const [date, setDate] = useState(localIso());
  const [type, setType] = useState('cardio');
  const [minutes, setMinutes] = useState('30');
  const [calories, setCalories] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    (d: { date: string; type: string; duration_minutes: number; calories: number | null }) => endpoints.fitness.createWorkout({ date: d.date, type: d.type, duration_minutes: d.duration_minutes, calories: d.calories }),
    { invalidate: FITNESS_KEYS, success: 'Workout logged', error: "Couldn't log the workout" },
  );

  const duration = wholeAtLeast(minutes, 1);
  const kcal = calories.trim() === '' ? null : wholeAtLeast(calories, 0);
  const minutesError = duration === null ? 'Minutes must be a whole number above 0.' : undefined;
  const caloriesError = calories.trim() !== '' && kcal === null ? 'Calories must be a whole number, 0 or more.' : undefined;

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (minutesError || caloriesError || duration === null) return;
    const res = await save.mutate({ date, type, duration_minutes: duration, calories: kcal });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title="Log workout"
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>Log</Button>
        </>
      }
    >
      <form className="fh-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <div className="fh-form-row">
          <Field label="Date"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {['cardio', 'strength', 'flexibility', 'sports'].map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
        </div>
        <div className="fh-form-row">
          <Field label="Minutes" error={submitted ? minutesError : undefined}>
            <Input type="number" min={1} value={minutes} onChange={(e) => setMinutes(e.target.value)} autoFocus />
          </Field>
          <Field label="Calories" help="Optional." error={submitted ? caloriesError : undefined}>
            <Input type="number" min={0} value={calories} onChange={(e) => setCalories(e.target.value)} />
          </Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};

/** A numeric fitness goal: a name, a target, a unit and where you are now. */
export const NewGoalDialog = ({ onClose }: { onClose: () => void }) => {
  const [name, setName] = useState('');
  const [target, setTarget] = useState('10');
  const [unit, setUnit] = useState('km');
  const [current, setCurrent] = useState('0');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    (d: { name: string; target: number; unit: string; current: number }) => endpoints.fitness.createGoal({ name: d.name, target: d.target, unit: d.unit, current: d.current }),
    { invalidate: FITNESS_KEYS, success: (g) => `Created goal “${g.name}”`, error: "Couldn't create the goal" },
  );

  const t = wholeAtLeast(target, 1);
  const c = wholeAtLeast(current, 0);
  const errors = {
    name: name.trim() ? undefined : 'Enter a name for the goal.',
    target: t === null ? 'Target must be a whole number above 0.' : undefined,
    current: c === null ? 'Current must be a whole number, 0 or more.' : undefined,
  };

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (errors.name || errors.target || errors.current || t === null || c === null) return;
    const res = await save.mutate({ name: name.trim(), target: t, unit: unit.trim(), current: c });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title="New fitness goal"
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>Create</Button>
        </>
      }
    >
      <form className="fh-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Goal name" required error={submitted ? errors.name : undefined}>
          <Input placeholder="e.g. Run 50km this month" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <div className="fh-form-row">
          <Field label="Target" error={submitted ? errors.target : undefined}><Input type="number" min={1} value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
          <Field label="Unit"><Input value={unit} onChange={(e) => setUnit(e.target.value)} /></Field>
          <Field label="Current" error={submitted ? errors.current : undefined}><Input type="number" min={0} value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
