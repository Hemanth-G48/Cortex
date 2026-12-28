import { useState, type FormEvent } from 'react';
import { useMutation } from '../../data/useMutation';
import { Button, Field, Input, Textarea } from '../../design/ui';
import { Plus } from '../../design/icons';
import { endpoints } from '../../services/api';

interface SubjectFormProps {
  programId: number;
  onCreated: () => void;
}

/** Create a subject under a program (plan Phase 75). */
export const SubjectForm = ({ programId, onCreated }: SubjectFormProps) => {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [semester, setSemester] = useState<number | null>(1);
  const [credits, setCredits] = useState(3);
  const [description, setDescription] = useState('');
  const [tried, setTried] = useState(false);
  const create = useMutation(
    (d: { name: string; code: string; semester: number | null; credits: number; description: string | null }) => endpoints.admin.createSubject(programId, { name: d.name, code: d.code, semester: d.semester, credits: d.credits, description: d.description }),
    { success: 'Subject created', error: "Couldn't create the subject" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim() || !code.trim()) return;
    const res = await create.mutate({ name: name.trim(), code: code.trim(), semester, credits, description: description.trim() || null });
    if (!res.ok) return;
    setName(''); setCode(''); setDescription(''); setTried(false);
    onCreated();
  };

  return (
    <form className="st-form" onSubmit={(e) => void submit(e)} noValidate aria-label="Add subject">
      <Field label="Subject name" required error={tried && !name.trim() ? 'Enter the subject name.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Data Structures" />
      </Field>
      <Field label="Subject code" required error={tried && !code.trim() ? 'Enter a code.' : undefined}>
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. CS201" />
      </Field>
      <div className="st-form-row">
        <Field label="Semester">
          <Input type="number" min={1} max={16} value={semester ?? ''} onChange={(e) => setSemester(e.target.value ? Number(e.target.value) : null)} />
        </Field>
        <Field label="Credits">
          <Input type="number" min={1} max={12} value={credits} onChange={(e) => setCredits(Number(e.target.value))} />
        </Field>
      </div>
      <Field label="Description (optional)">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </Field>
      <div>
        <Button type="submit" variant="primary" leadingIcon={<Plus size={16} />} loading={create.isPending}>Create subject</Button>
      </div>
    </form>
  );
};
