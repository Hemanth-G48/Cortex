import { useState } from 'react';
import { Modal } from '../shared/Modal';
import { Button, Field, Input, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { LifeArea } from '../../services/api';
import '../questcentre/quest-centre.css';

interface LifeAreaModalProps {
  area: LifeArea | null;
  onClose: () => void;
  onSaved: (updated: LifeArea) => void;
}

/** Edit a life area's name, goal and progress. (The Quest Centre now edits areas in LifeAreasGridQC; this stays for its tests and callers.) */
export function LifeAreaModal({ area, onClose, onSaved }: LifeAreaModalProps) {
  const [name, setName] = useState(area?.name ?? '');
  const [description, setDescription] = useState(area?.description ?? '');
  const [progress, setProgress] = useState(area?.progress_percent ?? 0);
  const [submitted, setSubmitted] = useState(false);
  const nameError = name.trim() ? undefined : 'Enter a name for the life area.';

  const save = useMutation(
    () => endpoints.lifeAreas.update(area!.id, { name: name.trim(), description, progress_percent: progress }),
    { invalidate: [['life-areas'], ['quest-centre']], success: 'Life area saved', error: "Couldn't save the life area" },
  );

  const submit = async () => {
    setSubmitted(true);
    if (nameError || !area || save.isPending) return;
    const res = await save.mutate();
    if (res.ok) onSaved(res.data);
  };

  return (
    <Modal title="Edit Life Area" onClose={onClose}>
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name" error={submitted ? nameError : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Description / Goal"><Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label={`Progress: ${progress}%`}>
          <Input type="range" min={0} max={100} value={progress} onChange={(e) => setProgress(Number(e.target.value))} />
        </Field>
        <div className="qc-actions-row">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
