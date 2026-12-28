import { useState, type FormEvent } from 'react';
import { useMutation } from '../../data/useMutation';
import { Button, Field, Input, Textarea } from '../../design/ui';
import { Plus } from '../../design/icons';
import { endpoints } from '../../services/api';

interface UnitFormProps {
  subjectId: number;
  onCreated: () => void;
}

/** Create a unit under a subject (plan Phase 75). */
export const UnitForm = ({ subjectId, onCreated }: UnitFormProps) => {
  const [unitNumber, setUnitNumber] = useState(1);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tried, setTried] = useState(false);
  const create = useMutation(
    (d: { unit_number: number; name: string; description: string | null }) => endpoints.admin.createUnit(subjectId, { unit_number: d.unit_number, name: d.name, description: d.description }),
    { success: 'Unit created', error: "Couldn't create the unit" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim()) return;
    const res = await create.mutate({ unit_number: unitNumber, name: name.trim(), description: description.trim() || null });
    if (!res.ok) return;
    // The next unit is usually the next number.
    setName(''); setDescription(''); setTried(false); setUnitNumber((n) => n + 1);
    onCreated();
  };

  return (
    <form className="st-form" onSubmit={(e) => void submit(e)} noValidate aria-label="Add unit">
      <div className="st-form-row is-narrow-first">
        <Field label="Unit number">
          <Input type="number" min={1} value={unitNumber} onChange={(e) => setUnitNumber(Number(e.target.value))} />
        </Field>
        <Field label="Unit name" required error={tried && !name.trim() ? 'Enter the unit name.' : undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Arrays & Linked Lists" />
        </Field>
      </div>
      <Field label="Description (optional)">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </Field>
      <div>
        <Button type="submit" variant="primary" leadingIcon={<Plus size={16} />} loading={create.isPending}>Create unit</Button>
      </div>
    </form>
  );
};
