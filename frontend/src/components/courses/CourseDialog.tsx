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
  /** Called with the saved course after a create or an edit (e.g. to refresh the detail page). */
  onSaved?: (course: Course) => void;
  /** Existing course to edit (pre-fills the form); omit to create. */
  course?: Course | null;
}

/** The one course form (create and edit). Used by the Courses and Grades tabs; the server assigns the owner. */
export const CourseDialog = ({ open, onClose, onCreated, onSaved, course }: Props) => {
  if (!open) return null;
  return <CourseForm key={course?.id ?? 'new'} course={course ?? null} onClose={onClose} onCreated={onCreated} onSaved={onSaved} />;
};

const CourseForm = ({ course, onClose, onCreated, onSaved }: Omit<Props, 'open'>) => {
  const formId = useId();
  const [title, setTitle] = useState(course?.title ?? '');
  const [touched, setTouched] = useState(false);
  const save = useMutation(
    // Credits are not sent: CourseCreate has no `credits` field, so the server would drop it (CR-E1-1).
    (v: { title: string }) => (course ? endpoints.courses.update(course.id, { title: v.title }) : endpoints.courses.create({ title: v.title })),
    {
      invalidate: [['courses'], ['grades']],
      success: (c) => (course ? `Updated “${c.title}”` : `Added “${c.title}”`),
      error: course ? "Couldn't update the course" : "Couldn't add the course",
    },
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim()) return;
    const res = await save.mutate({ title: title.trim() });
    if (res.ok) {
      if (!course) onCreated?.(res.data);
      onSaved?.(res.data);
      onClose();
    }
  };

  return (
    <Dialog
      open
      title={course ? 'Edit course' : 'New course'}
      description={course ? 'Rename this course. Its grades and notes stay linked.' : 'Add a course by hand. Courses from Second Brain and Google Classroom appear after a sync.'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>{course ? 'Save changes' : 'Add course'}</Button>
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
