import { useState } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { useProfile } from '../../hooks/useProfile';
import { localIso } from '../../utils/localDate';
import { FITNESS_KEYS } from '../../hooks/useFitnessHubData';
import type { FhQuickActionKind } from './FhQuickActions';

interface Props {
  kind: FhQuickActionKind;
  onClose: () => void;
  onCreated: () => void;
  /** Muscle groups an exercise can belong to (without one it would not show in the grid). */
  muscleGroups?: { id: number; name: string }[];
}

const TITLES: Record<FhQuickActionKind, string> = {
  exercise: 'Add Exercise',
  expense: 'Add New Expense',
  'muscle-group': 'Add Muscle Group',
  habit: 'Add New Habit',
  'weight-goal': 'Add New Weight Goal',
};

const DONE: Record<FhQuickActionKind, string> = {
  exercise: 'Exercise added',
  expense: 'Expense added',
  'muscle-group': 'Muscle group added',
  habit: 'Habit created',
  'weight-goal': 'Weight goal saved',
};

/** The five quick-action forms in one dialog. Every field is validated before anything is sent. */
export const FhCreateModal = ({ kind, onClose, onCreated, muscleGroups = [] }: Props) => {
  const { profile } = useProfile();
  const [name, setName] = useState('');
  const [cost, setCost] = useState('');
  const [category, setCategory] = useState('Supplement');
  const [bodyPart, setBodyPart] = useState('Upper');
  const [groupId, setGroupId] = useState('');
  const [sets, setSets] = useState('3');
  const [reps, setReps] = useState('10');
  const [weight, setWeight] = useState('');
  const [initial, setInitial] = useState('');
  const [current, setCurrent] = useState('');
  const [target, setTarget] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    async () => {
      if (kind === 'exercise') {
        return endpoints.fitnessHub.createExercise({
          name: name.trim(), muscle_group_id: groupId ? Number(groupId) : null, sets: Number(sets) || 3, reps: Number(reps) || 10, weight: Number(weight) || 0,
        });
      }
      if (kind === 'expense') return endpoints.fitnessHub.createExpense({ title: name.trim(), cost: Number(cost), category, date: localIso() });
      if (kind === 'muscle-group') return endpoints.fitnessHub.createMuscleGroup({ name: name.trim(), body_part: bodyPart, sort_order: 99 });
      if (kind === 'habit') {
        return endpoints.habits.create({ name: name.trim(), habit_type: 'good', xp_reward: 30, xp_penalty: 20, frequency: 'daily', target_count: 1, user_id: 1 });
      }
      return endpoints.fitnessHub.updateWeightGoal(profile?.id ?? 1, { initial: Number(initial), current: Number(current), target: Number(target) });
    },
    { invalidate: kind === 'habit' ? [...FITNESS_KEYS, ['habits']] : FITNESS_KEYS, success: DONE[kind], error: "Couldn't save" },
  );

  const needsName = kind !== 'weight-goal';
  const number = (v: string) => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const positive = (v: string) => (number(v) ?? 0) > 0;
  const errors = {
    name: needsName && !name.trim() ? 'Enter a name.' : undefined,
    cost: kind === 'expense' && (number(cost) ?? -1) < 0 ? 'Enter the cost, 0 or more.' : undefined,
    initial: kind === 'weight-goal' && !positive(initial) ? 'Enter your starting weight.' : undefined,
    current: kind === 'weight-goal' && !positive(current) ? 'Enter your current weight.' : undefined,
    target: kind === 'weight-goal' && !positive(target) ? 'Enter your target weight.' : undefined,
  };
  const hasError = Object.values(errors).some(Boolean);

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (hasError) return;
    const res = await save.mutate();
    if (res.ok) { onCreated(); onClose(); }
  };
  const show = (k: keyof typeof errors) => (submitted ? errors[k] : undefined);
  const placeholder = { expense: 'e.g. Whey Protein', 'muscle-group': 'e.g. Neck', habit: 'e.g. Morning Run', exercise: 'e.g. Squat', 'weight-goal': '' }[kind];

  return (
    <Dialog
      open
      title={TITLES[kind]}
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
        {needsName && (
          <Field label={kind === 'expense' ? 'Title' : 'Name'} required error={show('name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder} autoFocus />
          </Field>
        )}
        {kind === 'expense' && (
          <>
            <Field label="Cost ($)" required error={show('cost')}>
              <Input type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
            </Field>
            <Field label="Category">
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="Supplement">Supplement</option>
                <option value="Equipment">Equipment</option>
                <option value="Gym">Gym</option>
              </Select>
            </Field>
          </>
        )}
        {kind === 'muscle-group' && (
          <Field label="Body part">
            <Select value={bodyPart} onChange={(e) => setBodyPart(e.target.value)}>
              <option value="Upper">Upper</option>
              <option value="Lower">Lower</option>
            </Select>
          </Field>
        )}
        {kind === 'exercise' && (
          <>
            {muscleGroups.length > 0 && (
              <Field label="Muscle group" help="Without one the exercise only shows under All exercises.">
                <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">None</option>
                  {muscleGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </Select>
              </Field>
            )}
            <div className="fh-form-row">
              <Field label="Sets"><Input type="number" min={1} value={sets} onChange={(e) => setSets(e.target.value)} /></Field>
              <Field label="Reps"><Input type="number" min={1} value={reps} onChange={(e) => setReps(e.target.value)} /></Field>
              <Field label="Weight (kg)"><Input type="number" min={0} step="0.5" value={weight} onChange={(e) => setWeight(e.target.value)} /></Field>
            </div>
          </>
        )}
        {kind === 'weight-goal' && (
          <div className="fh-form-row">
            <Field label="Initial (kg)" error={show('initial')}><Input type="number" min={0} step="0.1" value={initial} onChange={(e) => setInitial(e.target.value)} autoFocus /></Field>
            <Field label="Current (kg)" error={show('current')}><Input type="number" min={0} step="0.1" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
            <Field label="Target (kg)" error={show('target')}><Input type="number" min={0} step="0.1" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
          </div>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
