import { useState, type FormEvent } from 'react';
import { useMutation } from '../../data/useMutation';
import { Button, Field, Input, Textarea } from '../../design/ui';
import { Plus } from '../../design/icons';
import { endpoints } from '../../services/api';

interface ProgramFormProps {
  institutionId: number;
  onCreated: () => void;
}

/** Create a program under an institution (plan Phase 75). */
export const ProgramForm = ({ institutionId, onCreated }: ProgramFormProps) => {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [duration, setDuration] = useState(8);
  const [description, setDescription] = useState('');
  const [tried, setTried] = useState(false);
  const create = useMutation(
    (d: { name: string; code: string; duration: number; description: string | null }) => endpoints.admin.createProgram(institutionId, { name: d.name, code: d.code, duration: d.duration, description: d.description }),
    { success: 'Program created', error: "Couldn't create the program" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim() || !code.trim()) return;
    const res = await create.mutate({ name: name.trim(), code: code.trim(), duration, description: description.trim() || null });
    if (!res.ok) return;
    setName(''); setCode(''); setDescription(''); setTried(false);
    onCreated();
  };

  return (
    <form className="st-form" onSubmit={(e) => void submit(e)} noValidate aria-label="Add program">
      <Field label="Program name" required error={tried && !name.trim() ? 'Enter the program name.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. B.Sc. Computer Science" />
      </Field>
      <div className="st-form-row">
        <Field label="Program code" required error={tried && !code.trim() ? 'Enter a code.' : undefined}>
          <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. CS" />
        </Field>
        <Field label="Duration (semesters)">
          <Input type="number" min={1} max={16} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
        </Field>
      </div>
      <Field label="Description (optional)">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </Field>
      <div>
        <Button type="submit" variant="primary" leadingIcon={<Plus size={16} />} loading={create.isPending}>Create program</Button>
      </div>
    </form>
  );
};
