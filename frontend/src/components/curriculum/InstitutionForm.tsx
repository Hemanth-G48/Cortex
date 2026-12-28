import { useState, type FormEvent } from 'react';
import { useMutation } from '../../data/useMutation';
import { Button, Field, Input, Textarea } from '../../design/ui';
import { Plus } from '../../design/icons';
import { endpoints } from '../../services/api';

interface InstitutionFormProps {
  onCreated: () => void;
}

/** Create-institution form (plan Phase 74). New institutions start as Pending until approved in the table. */
export const InstitutionForm = ({ onCreated }: InstitutionFormProps) => {
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [description, setDescription] = useState('');
  const [tried, setTried] = useState(false);
  const create = useMutation(
    (d: { name: string; short_name: string; description: string | null }) => endpoints.admin.createInstitution({ name: d.name, short_name: d.short_name, description: d.description }),
    { success: (i) => `Institution “${i.name}” created`, error: "Couldn't create the institution" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim() || !shortName.trim()) return;
    const res = await create.mutate({ name: name.trim(), short_name: shortName.trim(), description: description.trim() || null });
    if (!res.ok) return;
    setName(''); setShortName(''); setDescription(''); setTried(false);
    onCreated();
  };

  return (
    <form className="st-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="st-form-row is-narrow-first">
        <Field label="Institution name" required error={tried && !name.trim() ? 'Enter the institution name.' : undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. National University of Science" />
        </Field>
        <Field label="Short name" required error={tried && !shortName.trim() ? 'Enter a short name.' : undefined}>
          <Input value={shortName} onChange={(e) => setShortName(e.target.value)} placeholder="e.g. NUS" />
        </Field>
      </div>
      <Field label="Description (optional)">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </Field>
      <div>
        <Button type="submit" variant="primary" leadingIcon={<Plus size={16} />} loading={create.isPending}>Create institution</Button>
      </div>
    </form>
  );
};
