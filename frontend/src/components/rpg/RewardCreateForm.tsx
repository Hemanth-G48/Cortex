import { useState } from 'react';
import { Button, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Reward } from '../../services/api';
import '../questcentre/quest-centre.css';

export const REWARD_CATEGORIES = ['Entertainment', 'Food', 'Break', 'Shopping', 'Self Care', 'Other'];

interface Props {
  editing?: Reward | null;
  onClose: () => void;
}

/** Create / edit dialog for a reward. */
export function RewardCreateForm({ editing, onClose }: Props) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [category, setCategory] = useState(editing?.category ?? '');
  const [cost, setCost] = useState(String(editing?.xp_cost ?? 50));
  const [submitted, setSubmitted] = useState(false);
  const costN = Number(cost);
  const errors = {
    title: title.trim() ? undefined : 'Enter a title for the reward.',
    cost: cost.trim() !== '' && Number.isInteger(costN) && costN > 0 ? undefined : 'XP cost must be a whole number above 0.',
  };

  const save = useMutation(
    () => editing
      ? endpoints.rewards.update(editing.id, { title: title.trim(), description: description.trim() || null, xp_cost: costN, category })
      : endpoints.rewards.create({ title: title.trim(), description: description.trim() || null, xp_cost: costN, category }),
    { invalidate: [['rewards']], success: editing ? 'Reward updated' : 'Reward created', error: "Couldn't save the reward" },
  );

  const submit = async () => {
    setSubmitted(true);
    if (errors.title || errors.cost || save.isPending) return;
    const res = await save.mutate();
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={editing ? 'Edit reward' : 'New reward'}
      onClose={onClose}
      busy={save.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => void submit()}>{editing ? 'Save changes' : 'Create reward'}</Button></>}
    >
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Reward title" error={submitted ? errors.title : undefined}><Input aria-required="true" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Description"><Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="qc-form-grid">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">None</option>
              {(editing?.category && !REWARD_CATEGORIES.includes(editing.category) ? [...REWARD_CATEGORIES, editing.category] : REWARD_CATEGORIES).map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="XP cost" error={submitted ? errors.cost : undefined}><Input type="number" inputMode="numeric" min={1} value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
