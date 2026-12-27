import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Mission } from '../../services/api';
import '../questcentre/quest-centre.css';

const TYPES = ['Side Project', 'Work Project', 'Personal', 'Learning', 'Health'];

interface Props {
  editing?: Mission | null;
  onClose: () => void;
}

/** Create / edit dialog for a mission. */
export function MissionCreateForm({ editing, onClose }: Props) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [type, setType] = useState(editing?.mission_type ?? '');
  const [priority, setPriority] = useState(editing?.priority ?? 'Medium');
  const [due, setDue] = useState(editing?.due_date ?? '');
  const [xp, setXp] = useState(String(editing?.xp_reward ?? 100));
  const [submitted, setSubmitted] = useState(false);
  const xpN = Number(xp);
  const errors = {
    title: title.trim() ? undefined : 'Enter a title for the mission.',
    xp: xp.trim() !== '' && Number.isInteger(xpN) && xpN > 0 ? undefined : 'XP must be a whole number above 0.',
  };

  const save = useMutation(
    () => editing
      ? endpoints.missions.update(editing.id, { title: title.trim(), description: description.trim() || null, mission_type: type || null, priority, due_date: due || null, xp_reward: xpN, status: editing.status })
      : endpoints.missions.create({ title: title.trim(), description: description.trim() || null, mission_type: type || null, priority, due_date: due || null, xp_reward: xpN, status: 'Not started' }),
    { invalidate: [['missions'], ['quest-centre']], success: editing ? 'Mission updated' : 'Mission created', error: "Couldn't save the mission" },
  );

  const submit = async () => {
    setSubmitted(true);
    if (errors.title || errors.xp || save.isPending) return;
    const res = await save.mutate();
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={editing ? 'Edit mission' : 'New mission'}
      onClose={onClose}
      busy={save.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => void submit()}>{editing ? 'Save changes' : 'Create mission'}</Button></>}
    >
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Mission title" error={submitted ? errors.title : undefined}><Input aria-required="true" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Description"><Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="qc-form-grid">
          <Field label="Mission type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">None</option>
              {TYPES.map((t) => <option key={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}><option>Low</option><option>Medium</option><option>High</option></Select>
          </Field>
          <Field label="XP reward" error={submitted ? errors.xp : undefined}><Input type="number" inputMode="numeric" min={1} value={xp} onChange={(e) => setXp(e.target.value)} /></Field>
          <Field label="Due date"><DateInput value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
