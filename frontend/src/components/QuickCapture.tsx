import { useEffect, useRef, useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Tabs, Textarea, cx } from '../design/ui';
import { emit } from '../data/events';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { useProfile } from '../hooks/useProfile';
import { endpoints } from '../services/api';
import { localIso } from '../utils/localDate';
import { PRIORITIES } from './taskmanager/taskUtils';
import './quick-capture.css';

export type CaptureKind = 'task' | 'assignment' | 'note';

interface Props {
  open: boolean;
  kind?: CaptureKind;
  onClose: () => void;
}

const KINDS = [
  { id: 'task', label: 'Task' },
  { id: 'assignment', label: 'Assignment' },
  { id: 'note', label: 'Note' },
];

/**
 * Quick capture dialog (Ctrl+Shift+A, the top bar "New" button, the palette). One title field and the few
 * fields the backend really requires per kind: a task needs only a title, an assignment needs an explicit due
 * date (it used to default silently to today), a note needs a course.
 */
export function QuickCapture({ open, kind, onClose }: Props) {
  const { profile } = useProfile();
  const [tab, setTab] = useState<CaptureKind>('task');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState('Medium');
  const [courseId, setCourseId] = useState('');
  const [content, setContent] = useState('');
  const [touched, setTouched] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  // Courses and name suggestions are only fetched while the dialog is open.
  const courses = useRequest(['courses', 'list'], () => endpoints.courses.list(), { enabled: open, staleTime: 60_000 });
  const subjects = useRequest(['enrollment', 'summary'], () => endpoints.enrollment.summary(), { enabled: open && tab === 'assignment', retry: false });

  useEffect(() => {
    if (!open) return;
    setTab(kind ?? 'task');
    setTouched(false);
  }, [open, kind]);

  // The Dialog focuses its first control (the tab); the title field is where typing starts.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => titleRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  const reset = () => {
    setTitle('');
    setDue('');
    setContent('');
    setCourseId('');
    setTouched(false);
  };
  const done = () => {
    reset();
    onClose();
  };

  const createTask = useMutation(
    () => endpoints.tasks.create({ title: title.trim(), priority_tag: priority, due_date: due || undefined, status: 'Not started', user_id: profile?.id }),
    { invalidate: [['tasks']], success: 'Task added', error: 'Could not add the task' },
  );
  const createAssignment = useMutation(
    () => endpoints.assignments.create({ title: title.trim(), due_date: due, status: 'Not started', ...(courseId ? { course_id: Number(courseId) } : {}) }),
    { invalidate: [['assignments']], success: 'Assignment added', error: 'Could not add the assignment' },
  );
  const createNote = useMutation(
    () => endpoints.notes.create({ title: title.trim(), content, course_id: Number(courseId), created_date: localIso(), pinned: false }),
    { invalidate: [['notes']], success: 'Note saved', error: 'Could not save the note' },
  );
  const busy = createTask.isPending || createAssignment.isPending || createNote.isPending;

  const missing =
    !title.trim() ? 'Give it a title.'
    : tab === 'assignment' && !due ? 'An assignment needs a due date.'
    : tab === 'note' && !courseId ? 'Pick the course this note belongs to.'
    : '';

  const submit = async () => {
    setTouched(true);
    if (missing || busy) return;
    const m = tab === 'task' ? createTask : tab === 'assignment' ? createAssignment : createNote;
    const r = await m.mutate(undefined as never);
    if (!r.ok) return; // the failure toast has Retry; the form keeps what was typed
    if (tab === 'task') emit('tasks:changed');
    done();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
      e.preventDefault();
      void submit();
    }
  };

  const err = touched ? missing : '';
  const noCourses = courses.status === 'ready' && (courses.data?.length ?? 0) === 0;
  const verb = tab === 'task' ? 'Add task' : tab === 'assignment' ? 'Add assignment' : 'Save note';

  return (
    <Dialog
      open={open}
      title="Quick capture"
      description="Add something without leaving the page."
      onClose={done}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={done} disabled={busy}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>{verb}</Button>
        </>
      }
    >
      <div className="qc" onKeyDown={onKeyDown}>
        <Tabs label="What to add" items={KINDS} value={tab} onChange={(id) => { setTab(id as CaptureKind); setTouched(false); }} />
        <Field label={tab === 'task' ? 'Task' : tab === 'assignment' ? 'Assignment name' : 'Note title'} error={err && !title.trim() ? err : undefined} required>
          <Input ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} list="qc-subjects" autoComplete="off" />
        </Field>
        {tab === 'assignment' && (
          <datalist id="qc-subjects">
            {(subjects.data?.subjects ?? []).map((s) => <option key={s.name} value={s.name} />)}
          </datalist>
        )}

        {tab !== 'note' && (
          <div className="qc-row">
            <Field label={tab === 'task' ? 'Due date (optional)' : 'Due date'} error={err && title.trim() && tab === 'assignment' && !due ? err : undefined} required={tab === 'assignment'}>
              <DateInput value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
            {tab === 'assignment' && (
              <Button variant="secondary" size="sm" className="qc-today" onClick={() => setDue(localIso())}>Today</Button>
            )}
            {tab === 'task' && (
              <Field label="Priority">
                <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
              </Field>
            )}
          </div>
        )}

        {tab !== 'task' && (
          <Field
            label={tab === 'note' ? 'Course' : 'Course (optional)'}
            required={tab === 'note'}
            error={err && title.trim() && tab === 'note' && !courseId ? err : undefined}
            help={noCourses && tab === 'note' ? 'No courses yet. Add one in Courses first.' : undefined}
          >
            <Select value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={courses.status === 'loading'}>
              <option value="">{courses.status === 'loading' ? 'Loading courses…' : 'Choose a course'}</option>
              {(courses.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </Select>
          </Field>
        )}

        {tab === 'note' && (
          <Field label="Note">
            <Textarea rows={4} value={content} onChange={(e) => setContent(e.target.value)} />
          </Field>
        )}
        {courses.status === 'error' && tab !== 'task' && (
          <p className={cx('qc-warn')} role="alert">Courses could not be loaded. <Button variant="ghost" size="sm" onClick={courses.reload}>Retry</Button></p>
        )}
      </div>
    </Dialog>
  );
}
