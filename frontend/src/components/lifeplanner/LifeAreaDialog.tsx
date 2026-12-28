import { useState } from 'react';
import { Button, Dialog, Field, Input } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { LifeArea } from '../../services/api';
import './life.css';

/** Create (area = null) or edit one life area: a name, how satisfied you are (1-10) and an optional goal. */
export const LifeAreaDialog = ({ area, onClose }: { area: LifeArea | null; onClose: () => void }) => {
  const [name, setName] = useState(area?.name ?? '');
  const [score, setScore] = useState(String(area?.satisfaction_score ?? 5));
  const [goal, setGoal] = useState(area?.goal ?? '');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    (d: { name: string; satisfaction_score: number; goal: string | null }) =>
      area
        ? endpoints.lifeAreas.update(area.id, { name: d.name, satisfaction_score: d.satisfaction_score, goal: d.goal })
        : endpoints.lifeAreas.create({ name: d.name, satisfaction_score: d.satisfaction_score, goal: d.goal }),
    {
      invalidate: [['life-areas'], ['life-planner']],
      success: (a) => (area ? `Updated “${a.name}”` : `Created “${a.name}”`),
      error: area ? "Couldn't update the life area" : "Couldn't create the life area",
    },
  );

  const scoreNum = Number(score);
  const nameError = name.trim() ? undefined : 'Enter a name for the life area.';
  const scoreError = Number.isInteger(scoreNum) && scoreNum >= 1 && scoreNum <= 10 ? undefined : 'Use a whole number from 1 to 10.';

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (nameError || scoreError) return;
    const res = await save.mutate({ name: name.trim(), satisfaction_score: scoreNum, goal: goal.trim() || null });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={area ? 'Edit life area' : 'New life area'}
      description="Track the parts of your life that matter most."
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{area ? 'Save changes' : 'Create'}</Button>
        </>
      }
    >
      <form className="lf-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Name" required error={submitted ? nameError : undefined}>
          <Input placeholder="e.g. Health, Career, Relationships" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Satisfaction (1-10)" error={submitted ? scoreError : undefined}>
          <Input type="number" min={1} max={10} value={score} onChange={(e) => setScore(e.target.value)} />
        </Field>
        <Field label="Goal" help="Optional.">
          <Input placeholder="What would better look like?" value={goal} onChange={(e) => setGoal(e.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
