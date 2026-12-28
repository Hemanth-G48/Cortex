import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { emit } from '../../data/events';
import { useProfile } from '../../hooks/useProfile';
import { endpoints, type Project, type Task } from '../../services/api';
import { PRIORITIES, STATUSES } from '../taskmanager/taskUtils';
import '../taskmanager/tasks.css';

interface TaskCreateModalProps {
  /** Projects for the project-select dropdown. */
  projects: Project[];
  /** Existing task when editing (pre-fills the form). */
  task?: Task | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * The one create/edit form for tasks (list, board; calendar and quick capture can adopt it):
 * title, subject, project, priority, due date, status. Built on the design Dialog.
 */
export const TaskCreateModal = ({ projects, task, onClose, onSaved }: TaskCreateModalProps) => {
  const { profile } = useProfile();
  const [title, setTitle] = useState(task?.title ?? '');
  const [subject, setSubject] = useState(task?.subject_tag ?? '');
  const [projectId, setProjectId] = useState<number | ''>(task?.project_id ?? '');
  const [priority, setPriority] = useState(task?.priority_tag ?? '');
  const [dueDate, setDueDate] = useState(task?.due_date ?? '');
  const [status, setStatus] = useState(task?.status ?? 'Not started');
  const [showError, setShowError] = useState(false);

  const save = useMutation(
    (body: Partial<Task>) => (task ? endpoints.tasks.update(task.id, body) : endpoints.tasks.create({ title: body.title, subject_tag: body.subject_tag, project_id: body.project_id, priority_tag: body.priority_tag, due_date: body.due_date, status: body.status, user_id: body.user_id })),
    { invalidate: [['tasks'], ['projects']], success: task ? 'Task updated' : 'Task created', error: "Couldn't save the task" },
  );

  const submit = async () => {
    if (save.isPending) return;
    if (!title.trim()) {
      setShowError(true);
      return;
    }
    const body: Partial<Task> = {
      title: title.trim(),
      subject_tag: subject.trim() || null,
      project_id: projectId === '' ? null : Number(projectId),
      priority_tag: priority || null,
      due_date: dueDate || null,
      status,
    };
    // user_id: the owner's id from the profile (the app is single-owner; 1 only until the profile has loaded).
    const res = await save.mutate(task ? body : { ...body, user_id: profile?.id ?? 1 });
    if (res.ok) {
      emit('tasks:changed');
      onSaved();
    }
  };

  return (
    <Dialog
      open
      title={task ? 'Edit Task' : 'Add New Task'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{task ? 'Save' : 'Create'}</Button>
        </>
      }
    >
      <form className="tk-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Title" required error={showError && !title.trim() ? 'Enter a title for the task.' : undefined}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="tk-form-grid">
          <Field label="Project (linked)">
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value === '' ? '' : Number(e.target.value))}>
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Due date">
            <DateInput value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="">None</option>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Subject tag" help="Optional. Groups the task with a course or topic.">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
