import { useState } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../design/ui';
import type { useHabitActions } from './habitData';
import './habits.css';

interface HabitFormDialogProps {
  create: ReturnType<typeof useHabitActions>['create'];
  onClose: () => void;
}

/** The Today tab's "New habit" form: a name, an optional note and how often it repeats. */
export const HabitFormDialog = ({ create, onClose }: HabitFormDialogProps) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [frequency, setFrequency] = useState('daily');
  const [submitted, setSubmitted] = useState(false);

  const nameError = name.trim() ? undefined : 'Enter a name for the habit.';

  const submit = async () => {
    if (create.isPending) return;
    setSubmitted(true);
    if (nameError) return;
    const res = await create.mutate({ name: name.trim(), description: description.trim() || null, frequency });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title="New habit"
      description="Pick something small you can log every day or week."
      onClose={onClose}
      busy={create.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={create.isPending}>Create Habit</Button>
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
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
