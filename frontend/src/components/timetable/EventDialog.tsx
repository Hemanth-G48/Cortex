import { useId, useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Course, ScheduleEvent } from '../../services/api';
import { DAY_NAMES, hhmm } from './timetable';
import '../courses/courses.css';

const TYPES = ['class', 'work', 'health', 'social', 'other'] as const;

interface FormState { title: string; day: string; start: string; end: string; type: string; location: string; course: string }

const blank = (day = 0): FormState => ({ title: '', day: String(day), start: '09:00', end: '10:00', type: 'class', location: '', course: '' });
const fromEvent = (e: ScheduleEvent): FormState => ({
  title: e.title, day: String(e.day_of_week), start: hhmm(e.start_time) ?? '', end: hhmm(e.end_time) ?? '',
  type: e.event_type ?? 'other', location: e.location ?? '', course: e.reference_type === 'course' && e.reference_id != null ? String(e.reference_id) : '',
});

interface Props {
  open: boolean;
  /** The event being edited; null creates a new one. */
  editing: ScheduleEvent | null;
  courses: Course[];
  onClose: () => void;
}

/** Create or edit one weekly event. Day numbers follow the server: 0 is Monday. */
export const EventDialog = ({ open, editing, courses, onClose }: Props) => {
  if (!open) return null;
  return <EventForm key={editing?.id ?? 'new'} editing={editing} courses={courses} onClose={onClose} />;
};

const EventForm = ({ editing, courses, onClose }: Omit<Props, 'open'>) => {
  const formId = useId();
  const [form, setForm] = useState<FormState>(() => (editing ? fromEvent(editing) : blank()));
  const [touched, setTouched] = useState(false);

  const save = useMutation(
    (b: { title: string; day_of_week: number; start_time: string; end_time: string; event_type: string; location: string | null; reference_type: string | null; reference_id: number | null }) =>
      editing
        ? endpoints.schedule.update(editing.id, { title: b.title, day_of_week: b.day_of_week, start_time: b.start_time, end_time: b.end_time, event_type: b.event_type, location: b.location, reference_type: b.reference_type, reference_id: b.reference_id })
        : endpoints.schedule.create({ title: b.title, day_of_week: b.day_of_week, start_time: b.start_time, end_time: b.end_time, event_type: b.event_type, location: b.location, reference_type: b.reference_type, reference_id: b.reference_id }),
    { invalidate: [['schedule']], success: (e) => (editing ? `Saved “${e.title}”` : `Added “${e.title}”`), error: editing ? "Couldn't save the event" : "Couldn't add the event" },
  );

  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const titleMissing = touched && !form.title.trim();
  // Zero-padded HH:MM strings sort like times.
  const timeError = !form.start || !form.end ? 'Pick a start and end time.' : form.end <= form.start ? 'End time must be after the start time.' : undefined;
  const types = TYPES.includes(form.type as (typeof TYPES)[number]) ? TYPES : [...TYPES, form.type];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!form.title.trim() || timeError) return;
    const res = await save.mutate({
      title: form.title.trim(), day_of_week: Number(form.day), start_time: form.start, end_time: form.end, event_type: form.type,
      location: form.location.trim() || null,
      reference_type: form.course ? 'course' : null, reference_id: form.course ? Number(form.course) : null,
    });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={editing ? 'Edit event' : 'New event'}
      description={editing ? undefined : 'A weekly event: it repeats every week on the day you pick.'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>{editing ? 'Save changes' : 'Add event'}</Button>
        </>
      }
    >
      <form id={formId} className="crs-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Event title" required error={titleMissing ? 'Give the event a title.' : undefined}>
          <Input value={form.title} onChange={set('title')} autoFocus maxLength={200} />
        </Field>
        <div className="crs-form-row">
          <Field label="Day of week">
            <Select value={form.day} onChange={set('day')}>
              {DAY_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
            </Select>
          </Field>
          <Field label="Event type">
            <Select value={form.type} onChange={set('type')}>
              {types.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
            </Select>
          </Field>
        </div>
        <div className="crs-form-row">
          <Field label="Start time" error={touched ? timeError : undefined}>
            <Input type="time" value={form.start} onChange={set('start')} />
          </Field>
          <Field label="End time">
            <Input type="time" value={form.end} onChange={set('end')} />
          </Field>
        </div>
        <Field label="Course" help="Optional. Colours the block like its course.">
          <Select value={form.course} onChange={set('course')}>
            <option value="">No course</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
        <Field label="Location (optional)">
          <Input value={form.location} onChange={set('location')} />
        </Field>
      </form>
    </Dialog>
  );
};
