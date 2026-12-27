import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Quest } from '../../services/api';
import { QUEST_CATEGORIES } from '../questcentre/qcData';
import '../questcentre/quest-centre.css';

interface Props {
  /** When set, the dialog edits this quest; otherwise it creates one. */
  editing?: Quest | null;
  onClose: () => void;
}

/** Create / edit dialog for a quest. XP is a whole number above 0 and a blank field is refused, never defaulted. */
export const QuestCreateForm = ({ editing, onClose }: Props) => {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [category, setCategory] = useState(editing?.category ?? '');
  const [priority, setPriority] = useState(editing?.priority ?? 'Medium');
  const [minutes, setMinutes] = useState(editing?.time_estimate != null ? String(editing.time_estimate) : '30');
  const [due, setDue] = useState(editing?.due_date ?? '');
  const [xp, setXp] = useState(String(editing?.xp_reward ?? 50));
  const [submitted, setSubmitted] = useState(false);

  const xpN = Number(xp);
  const minN = Number(minutes);
  const errors = {
    title: title.trim() ? undefined : 'Enter a title for the quest.',
    xp: xp.trim() !== '' && Number.isInteger(xpN) && xpN > 0 ? undefined : 'XP must be a whole number above 0.',
    minutes: minutes.trim() === '' || (Number.isInteger(minN) && minN >= 5 && minN <= 480) ? undefined : 'Time estimate is 5 to 480 minutes.',
  };

  const save = useMutation(
    () => {
      const time = minutes.trim() === '' ? null : minN;
      return editing
        ? endpoints.quests.update(editing.id, { title: title.trim(), description: description.trim() || null, category: category || null, priority, time_estimate: time, due_date: due || null, xp_reward: xpN, status: editing.status })
        : endpoints.quests.create({ title: title.trim(), description: description.trim() || null, category: category || null, priority, time_estimate: time, due_date: due || null, xp_reward: xpN, status: 'Not started' });
    },
    { invalidate: [['quests'], ['quest-centre']], success: editing ? 'Quest updated' : 'Quest created', error: "Couldn't save the quest" },
  );

  const submit = async () => {
    setSubmitted(true);
    if (errors.title || errors.xp || errors.minutes || save.isPending) return;
    const res = await save.mutate();
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={editing ? 'Edit quest' : 'New quest'}
      onClose={onClose}
      busy={save.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => void submit()}>{editing ? 'Save changes' : 'Create quest'}</Button></>}
    >
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Quest title" error={submitted ? errors.title : undefined}><Input aria-required="true" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Description"><Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="qc-form-grid">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">None</option>
              {QUEST_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option>Low</option><option>Medium</option><option>High</option>
            </Select>
          </Field>
          <Field label="XP reward" error={submitted ? errors.xp : undefined}><Input type="number" inputMode="numeric" min={1} value={xp} onChange={(e) => setXp(e.target.value)} /></Field>
          <Field label="Time estimate (min)" error={submitted ? errors.minutes : undefined}><Input type="number" inputMode="numeric" min={5} max={480} value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
          <Field label="Due date"><DateInput value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
