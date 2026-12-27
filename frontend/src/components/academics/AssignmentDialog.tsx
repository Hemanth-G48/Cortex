import { useId, useState, type FormEvent } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Assignment, Course } from '../../services/api';
import type { ApiError } from '../../data/errors';
import './academics.css';

export const ASSIGNMENT_TYPES = ['Homework', 'Quiz', 'Project', 'Test', 'Other'] as const;
export const ASSIGNMENT_STATUSES = ['Not started', 'In progress', 'Completed'] as const;

interface FormState {
  title: string;
  course_id: string;
  due_date: string;
  type: string;
  status: string;
  time_estimate: string;
  description: string;
}

interface Payload {
  title: string;
  description: string | null;
  course_id: number | null;
  due_date: string;
  status: string;
  type: string;
  time_estimate: number | null;
}

const blank = (): FormState => ({ title: '', course_id: '', due_date: '', type: 'Homework', status: 'Not started', time_estimate: '', description: '' });

const fromAssignment = (a: Assignment): FormState => ({
  title: a.title,
  course_id: a.course_id ? String(a.course_id) : '',
  due_date: a.due_date?.slice(0, 10) ?? '',
  type: a.type ?? 'Other',
  status: a.status,
  time_estimate: a.time_estimate ? String(a.time_estimate) : '',
  description: a.description ?? '',
});

/** Server-side 422 messages for one field (`detail[].loc` ends with the field name). */
const serverFieldError = (error: ApiError | null, name: string): string | undefined =>
  error?.fields.find((f) => f.loc[f.loc.length - 1] === name)?.msg;

interface Props {
  open: boolean;
  /** The row being edited; null creates a new assignment. */
  editing: Assignment | null;
  courses: Course[];
  coursesFailed: boolean;
  onClose: () => void;
}

/** Create / edit form. The server decides: fields it rejects (422) show under the field as well as in the toast. */
export const AssignmentDialog = ({ open, editing, courses, coursesFailed, onClose }: Props) => {
  // Remount per target so the form starts from the right record without an effect.
  if (!open) return null;
  return <AssignmentForm key={editing?.id ?? 'new'} editing={editing} courses={courses} coursesFailed={coursesFailed} onClose={onClose} />;
};

const AssignmentForm = ({ editing, courses, coursesFailed, onClose }: Omit<Props, 'open'>) => {
  const formId = useId();
  const [form, setForm] = useState<FormState>(() => (editing ? fromAssignment(editing) : blank()));
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<ApiError | null>(null);

  // PUT replaces the whole record: carry over what the form does not edit (attachment, colour).
  // Literal bodies on purpose: tools/api-contract-audit.py reads the keys of an inline object.
  const save = useMutation(
    (p: Payload) =>
      editing
        ? endpoints.assignments.update(editing.id, { title: p.title, description: p.description, course_id: p.course_id, due_date: p.due_date, status: p.status, type: p.type, time_estimate: p.time_estimate, file_url: editing.file_url ?? null, type_color: editing.type_color ?? null } as Partial<Assignment>)
        : endpoints.assignments.create({ title: p.title, description: p.description, course_id: p.course_id, due_date: p.due_date, status: p.status, type: p.type, time_estimate: p.time_estimate } as Partial<Assignment>),
    {
      invalidate: [['assignments']],
      success: (a) => (editing ? `Saved “${a.title}”` : `Added “${a.title}”`),
      error: editing ? "Couldn't save the assignment" : "Couldn't add the assignment",
    },
  );

  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const titleMissing = touched && !form.title.trim();
  const dueMissing = touched && !form.due_date;
  const minutes = form.time_estimate.trim() === '' ? null : Number(form.time_estimate);
  const minutesBad = minutes !== null && (!Number.isInteger(minutes) || minutes < 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!form.title.trim() || !form.due_date || minutesBad) return;
    const res = await save.mutate({
      title: form.title.trim(),
      description: form.description.trim() || null,
      course_id: form.course_id ? Number(form.course_id) : null,
      due_date: form.due_date,
      status: form.status,
      type: form.type,
      time_estimate: minutes,
    });
    if (res.ok) onClose();
    else setServerError(res.error);
  };

  const types = ASSIGNMENT_TYPES.includes(form.type as (typeof ASSIGNMENT_TYPES)[number]) ? ASSIGNMENT_TYPES : [...ASSIGNMENT_TYPES, form.type];

  return (
    <Dialog
      open
      title={editing ? 'Edit assignment' : 'New assignment'}
      description={editing ? undefined : 'Add something due. You can attach a file after it is created.'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>{editing ? 'Save changes' : 'Add assignment'}</Button>
        </>
      }
    >
      <form id={formId} className="acad-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Title" required error={titleMissing ? 'Give the assignment a title.' : serverFieldError(serverError, 'title')}>
          <Input value={form.title} onChange={set('title')} autoFocus maxLength={200} />
        </Field>
        <div className="acad-form-row">
          <Field
            label="Course"
            error={serverFieldError(serverError, 'course_id')}
            help={coursesFailed ? "Couldn't load your courses; you can still save without one." : undefined}
          >
            <Select value={form.course_id} onChange={set('course_id')}>
              <option value="">No course</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </Select>
          </Field>
          <Field label="Due date" required error={dueMissing ? 'Pick the due date.' : serverFieldError(serverError, 'due_date')}>
            <DateInput value={form.due_date} onChange={set('due_date')} />
          </Field>
        </div>
        <div className="acad-form-row">
          <Field label="Type">
            <Select value={form.type} onChange={set('type')}>
              {types.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={set('status')}>
              {ASSIGNMENT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Time estimate (minutes)" help="Optional." error={minutesBad ? 'Use a whole number of minutes.' : serverFieldError(serverError, 'time_estimate')}>
          <Input type="number" min={0} step={5} inputMode="numeric" value={form.time_estimate} onChange={set('time_estimate')} />
        </Field>
        <Field label="Notes" help="Optional.">
          <Textarea value={form.description} onChange={set('description')} rows={3} />
        </Field>
      </form>
    </Dialog>
  );
};
