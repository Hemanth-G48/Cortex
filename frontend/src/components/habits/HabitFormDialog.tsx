import { useState } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../design/ui';
import type { Habit } from '../../services/api';
import type { useHabitActions } from './habitData';
import './habits.css';

interface HabitFormDialogProps {
  create: ReturnType<typeof useHabitActions>['create'];
  update: ReturnType<typeof useHabitActions>['update'];
  /** Habit being edited (pre-fills the form); omit to create. */
  habit?: Habit | null;
  onClose: () => void;
}

/** The one habit form (create and edit): name, optional note, how often it repeats and its target. */
export const HabitFormDialog = ({ create, update, habit, onClose }: HabitFormDialogProps) => {
  const [name, setName] = useState(habit?.name ?? '');
  const [description, setDescription] = useState(habit?.description ?? '');
  const [frequency, setFrequency] = useState(habit?.frequency ?? 'daily');
  const [target, setTarget] = useState(String(habit?.target_count ?? 1));
  const [submitted, setSubmitted] = useState(false);

  const save = habit ? update : create;
  const nameError = name.trim() ? undefined : 'Enter a name for the habit.';
  const targetNumber = Number(target);
  const targetError =
    /^\d+$/.test(target.trim()) && Number.isInteger(targetNumber) && targetNumber >= 1 ? undefined : 'Enter a target of 1 or more.';

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (nameError || targetError) return;
    const change = { name: name.trim(), description: description.trim() || null, frequency, target_count: targetNumber };
    const res = habit ? await update.mutate({ habit, change }) : await create.mutate(change);
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={habit ? 'Edit habit' : 'New habit'}
      description={habit ? 'Update its name, how often it repeats or its target.' : 'Pick something small you can log every day or week.'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{habit ? 'Save changes' : 'Create Habit'}</Button>
        </>
      }
    >
      <form className="hb-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Name" error={submitted ? nameError : undefined}>
          <Input aria-required="true" placeholder="Habit name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Description" help="Optional.">
          <Input placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Repeats">
          <Select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </Select>
        </Field>
        <Field label="Target count" help="How many times each day or week. At least 1." error={submitted ? targetError : undefined}>
          <Input type="number" min={1} inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
