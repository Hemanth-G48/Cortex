import { useRef, useState } from 'react';
import { Badge, Button, Checkbox, Field, IconButton, Input, Select, cx, useConfirm } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import { useMutation } from '../../data/useMutation';
import { emit } from '../../data/events';
import { endpoints } from '../../services/api';
import type { Task } from '../../services/api';
import { relativeDate } from '../../utils/formatters';
import { setTaskDragData } from '../../deeptutor/calendar/taskDrag';
import { useInlineFormEscape } from '../../hooks/useInlineFormEscape';
import { useProfile } from '../../hooks/useProfile';
import { PRIORITIES, dueState, isDone, priorityTone } from './taskUtils';
import './tasks.css';

interface TaskListProps {
  tasks: Task[];
  /** Extra refresh for callers that do not read the shared ['tasks'] request (mutations already invalidate it). */
  onRefresh?: () => void;
  /** project id -> name, shown under the title. */
  projectNames?: Record<number, string>;
  /** Opens the full edit form (the page owns that dialog). Omit to hide the Edit action. */
  onEdit?: (task: Task) => void;
  /** Filters are active: an empty list says "no match" instead of "no tasks yet". */
  filtered?: boolean;
}

/** Task list: quick add (inline), optimistic complete with Undo, edit, delete behind a confirmation. */
export const TaskList = ({ tasks, onRefresh, projectNames, onEdit, filtered = false }: TaskListProps) => {
  const { profile } = useProfile();
  const confirm = useConfirm();
  const [showForm, setShowForm] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  useInlineFormEscape(showForm, () => setShowForm(false), addButtonRef);
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('Medium');
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  // PROD-4: warn, do not block. The first Save on a duplicate only shows the warning; the second Save
  // creates the task. The quick form has no date input, so "same date" means no due date.
  const [duplicateWarned, setDuplicateWarned] = useState(false);

  const create = useMutation((body: Partial<Task>) => endpoints.tasks.create({ title: body.title, priority_tag: body.priority_tag, subject_tag: body.subject_tag, status: body.status, user_id: body.user_id }), {
    invalidate: [['tasks']], success: 'Task added', error: "Couldn't add the task",
  });

  const toggle = useMutation(
    async ({ task, status }: { task: Task; status: string }) => {
      const saved = await endpoints.tasks.update(task.id, { status });
      if (status === 'Completed') {
        // Completing a task is echoed into today's vault note. Best-effort: a vault without a
        // reachable daily-life folder must not undo or block the completion.
        endpoints.kb.dailyNotes.completeTask({ title: task.title, task_id: task.id, source: 'task-list' }).catch(() => {});
      }
      return saved;
    },
    {
      invalidate: [['tasks']],
      optimistic: {
        key: ['tasks'],
        update: (prev: Task[], v) => prev.map((t) => (t.id === v.task.id ? { ...t, status: v.status } : t)),
      },
      success: (_r, v) => (v.status === 'Completed' ? `Completed “${v.task.title}”` : `Reopened “${v.task.title}”`),
      undo: (_r, v) => endpoints.tasks.update(v.task.id, { status: v.task.status }),
      error: "Couldn't update the task",
    },
  );

  const remove = useMutation((task: Task) => endpoints.tasks.delete(task.id), {
    invalidate: [['tasks']], success: 'Task deleted', error: "Couldn't delete the task",
  });

  const handleCreate = async () => {
    if (!title.trim() || create.isPending) return;
    const key = title.trim().toLowerCase();
    const duplicate = tasks.some((t) => t.title.trim().toLowerCase() === key && !t.due_date);
    if (duplicate && !duplicateWarned) {
      setDuplicateWarned(true);
      return;
    }
    setError('');
    const res = await create.mutate({
      title: title.trim(),
      priority_tag: priority,
      subject_tag: subject || undefined,
      status: 'Not started',
      user_id: profile?.id ?? 1,
    });
    if (!res.ok) {
      setError(res.error.userMessage);
      return;
    }
    setTitle('');
    setPriority('Medium');
    setSubject('');
    setDuplicateWarned(false);
    setShowForm(false);
    emit('tasks:changed');
    onRefresh?.();
  };

  const handleToggle = async (task: Task) => {
    const res = await toggle.mutate({ task, status: isDone(task) ? 'Not started' : 'Completed' });
    if (res.ok) {
      emit('tasks:changed');
      onRefresh?.();
    }
  };

  const handleDelete = async (task: Task) => {
    const ok = await confirm({ title: `Delete “${task.title}”?`, message: 'This permanently removes the task.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    const res = await remove.mutate(task);
    if (res.ok) {
      emit('tasks:changed');
      onRefresh?.();
    }
  };

  const active = tasks.filter((t) => !isDone(t));
  const done = tasks.filter(isDone);

  const row = (t: Task) => {
    const state = dueState(t);
    const completed = isDone(t);
    const sub = [t.project_id != null ? projectNames?.[t.project_id] : null, t.subject_tag].filter(Boolean).join(' · ');
    return (
      <li
        key={t.id}
        className={cx('tk-row', completed && 'is-done')}
        draggable={!completed}
        onDragStart={(event) => setTaskDragData(event.dataTransfer, { id: t.id, title: t.title })}
        title={completed ? undefined : 'Drag onto the calendar grid to block time'}
      >
        <div className="tk-main">
          <Checkbox checked={completed} onChange={() => void handleToggle(t)} label={<span className="tk-title">{t.title}</span>} />
          {sub && <span className="tk-sub">{sub}</span>}
        </div>
        <div className="tk-meta">
          {t.priority_tag && <Badge tone={priorityTone(t.priority_tag)} variant="outline" icon={false}>{t.priority_tag}</Badge>}
          {t.due_date && (state === 'overdue'
            ? <Badge tone="danger">Overdue · {relativeDate(t.due_date)}</Badge>
            : <span className="tk-due" title={t.due_date}>{state === 'today' ? 'Due today' : `Due ${relativeDate(t.due_date)}`}</span>)}
        </div>
        <div className="tk-actions">
          {onEdit && <Button variant="ghost" size="sm" aria-label={`Edit ${t.title}`} onClick={() => onEdit(t)}>Edit</Button>}
          <IconButton size="sm" aria-label={`Delete ${t.title}`} onClick={() => void handleDelete(t)}>
            <Trash2 size={14} aria-hidden="true" />
          </IconButton>
        </div>
      </li>
    );
  };

  return (
    <div className="tk-panel tk-panel-flush enhanced-task-list">
      <div className="tk-list-head">
        <span className="tk-list-count" aria-live="polite">{active.length} pending</span>
        <Button ref={addButtonRef} variant="secondary" size="sm" title="Quick add a task by title" onClick={() => setShowForm(!showForm)}>
          {showForm ? '− Cancel' : '+ Add'}
        </Button>
      </div>

      {showForm && (
        <div className="tk-quickadd task-add-form">
          <div className="tk-quickadd-row">
            <Field label="Task title" hideLabel>
              <Input
                placeholder="Task title…"
                value={title}
                onChange={(e) => { setTitle(e.target.value); setDuplicateWarned(false); if (error) setError(''); }}
                onKeyDown={(e) => e.key === 'Enter' && void handleCreate()}
              />
            </Field>
            <Field label="Priority" hideLabel>
              <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
              </Select>
            </Field>
            <Field label="Subject tag" hideLabel>
              <Input placeholder="Subject tag" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Button variant="primary" onClick={() => void handleCreate()} loading={create.isPending}>Save</Button>
          </div>
          {error && <p className="tk-quickadd-msg is-error task-add-error" role="alert">{error}</p>}
          {duplicateWarned && !error && (
            <p className="tk-quickadd-msg task-add-warning" role="alert">A task with this title already exists. Click Save again to add it anyway.</p>
          )}
        </div>
      )}

      {active.length > 0 && <ul className="tk-items task-list-items">{active.map(row)}</ul>}

      {done.length > 0 && (
        <details className="tk-done task-done-section">
          <summary>Completed ({done.length})</summary>
          <ul className="tk-items task-list-items">{done.map(row)}</ul>
        </details>
      )}

      {!tasks.length && (
        <p className="tk-empty-filter tk-muted">
          {filtered ? 'No tasks match these filters.' : 'No tasks yet. Use “+ Add” above or “New task” to create one.'}
        </p>
      )}
    </div>
  );
};
