import { useId, useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Course } from '../../services/api';
import './courses.css';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called with the created course once the server has it. */
  onCreated?: (course: Course) => void;
}

/** New course (manual). Used by the Courses and Grades tabs; the server assigns the owner. */
export const CourseDialog = ({ open, onClose, onCreated }: Props) => {
  if (!open) return null;
  return <CourseForm onClose={onClose} onCreated={onCreated} />;
};

const CourseForm = ({ onClose, onCreated }: Omit<Props, 'open'>) => {
  const formId = useId();
  const [title, setTitle] = useState('');
  const [touched, setTouched] = useState(false);
  const create = useMutation(
    // Credits are not sent: CourseCreate has no `credits` field, so the server would drop it (CR-E1-1).
    (v: { title: string }) => endpoints.courses.create({ title: v.title }),
    { invalidate: [['courses'], ['grades']], success: (c) => `Added “${c.title}”`, error: "Couldn't add the course" },
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim()) return;
    const res = await create.mutate({ title: title.trim() });
    if (res.ok) {
      onCreated?.(res.data);
      onClose();
    }
  };

  return (
    <Dialog
      open
      title="New course"
      description="Add a course by hand. Courses from Second Brain and Google Classroom appear after a sync."
      onClose={onClose}
      busy={create.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={create.isPending}>Add course</Button>
        </>
      }
    >
      <form id={formId} className="crs-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Course name" required error={touched && !title.trim() ? 'Give the course a name.' : undefined}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. AP Biology" autoFocus maxLength={200} />
        </Field>
      </form>
    </Dialog>
  );
};
