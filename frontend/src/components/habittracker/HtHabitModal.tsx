import { useState } from 'react';
import { Button, Dialog, Field, Input } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { HT_REFRESH } from '../../hooks/useHabitTrackerData';

interface Props {
  kind: 'good' | 'bad';
  onClose: () => void;
  onCreated?: () => void;
}

/** Good/Bad habit create dialog: posts with habit_type + XP values. */
export const HtHabitModal = ({ kind, onClose, onCreated }: Props) => {
  const good = kind === 'good';
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [xp, setXp] = useState(good ? 30 : 20);

  const create = useMutation(
    () =>
      endpoints.habits.create({
        name: name.trim(),
        description: description.trim() || null,
        habit_type: kind,
        xp_reward: good ? xp : 30,
        xp_penalty: good ? 20 : xp,
        frequency: 'daily',
        target_count: 1,
        user_id: 1,
      }),
    { invalidate: HT_REFRESH, success: `New ${kind} habit created`, error: "Couldn't create the habit" },
  );

  const submit = async () => {
    if (!name.trim() || create.isPending) return;
    const res = await create.mutate();
    if (res.ok) {
      onCreated?.();
      onClose();
    }
  };

  return (
    <Dialog
      open
      title={good ? 'New Good Habit' : 'New Bad Habit'}
      description={good ? 'Something to repeat: completing it earns XP.' : 'Something to cut back on: admitting a slip costs XP.'}
      onClose={onClose}
      busy={create.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button variant={good ? 'primary' : 'danger'} onClick={() => void submit()} loading={create.isPending} disabled={!name.trim()}>
            {`Create ${good ? 'Good' : 'Bad'} Habit`}
          </Button>
        </>
      }
    >
      <form className="ht-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name" required>
          <Input placeholder={good ? 'e.g. Deep Work' : 'e.g. Smoking'} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Description" help="Optional.">
          <Input placeholder="Optional" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={good ? 'XP reward' : 'XP penalty'}>
          <Input type="number" min={0} value={xp} onChange={(e) => setXp(Math.max(0, Number(e.target.value)))} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
