import { useId, useState, type FormEvent } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Course } from '../../services/api';
import type { ApiError } from '../../data/errors';
import './academics.css';

const serverFieldError = (error: ApiError | null, name: string): string | undefined =>
  error?.fields.find((f) => f.loc[f.loc.length - 1] === name)?.msg;

interface Props {
  open: boolean;
  courses: Course[];
  onClose: () => void;
}

/** Create-only: the server has no `PUT /exams/{id}`, so there is no edit form (change request CR-E3-1). */
export const ExamDialog = ({ open, courses, onClose }: Props) => {
  if (!open) return null;
  return <ExamForm courses={courses} onClose={onClose} />;
};

const ExamForm = ({ courses, onClose }: Omit<Props, 'open'>) => {
  const formId = useId();
  const [form, setForm] = useState({ title: '', course_id: '', date: '' });
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<ApiError | null>(null);

  const create = useMutation((d: { title: string; course_id: number; date: string }) => endpoints.exams.create({ title: d.title, course_id: d.course_id, date: d.date }), {
    invalidate: [['exams']],
    success: (e) => `Added “${e.title}”`,
    error: "Couldn't add the exam",
  });

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!form.title.trim() || !form.course_id || !form.date) return;
    const res = await create.mutate({ title: form.title.trim(), course_id: Number(form.course_id), date: form.date });
    if (res.ok) onClose();
    else setServerError(res.error);
  };

  return (
    <Dialog
      open
      title="New exam"
      description="Add an exam to track what is coming up."
      onClose={onClose}
      busy={create.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={create.isPending}>Add exam</Button>
        </>
      }
    >
      <form id={formId} className="acad-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Exam title" required error={touched && !form.title.trim() ? 'Give the exam a title.' : serverFieldError(serverError, 'title')}>
          <Input value={form.title} onChange={set('title')} autoFocus maxLength={200} />
        </Field>
        <div className="acad-form-row">
          <Field label="Course" required error={touched && !form.course_id ? 'Choose a course.' : serverFieldError(serverError, 'course_id')}>
            <Select value={form.course_id} onChange={set('course_id')}>
              <option value="" disabled>Select course</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </Select>
          </Field>
          <Field label="Date" required error={touched && !form.date ? 'Pick the exam date.' : serverFieldError(serverError, 'date')}>
            <DateInput value={form.date} onChange={set('date')} />
          </Field>
        </div>
      </form>
    </Dialog>
  );
};
