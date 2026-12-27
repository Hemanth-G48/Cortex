import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, ErrorState, Field, Input, LoadingState, SectionHeader } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints, type ProjectChecklistItem } from '../../services/api';
import '../taskmanager/tasks.css';

interface ProjectDetailProps {
  projectId: number;
  onClose: () => void;
}

/**
 * Drill-down panel: the project's checklist (ProjectTasks and Tasks linked by project_id), toggle
 * completed, add a new ProjectTask. Each kind toggles through its own route.
 */
export const ProjectDetail = ({ projectId, onClose }: ProjectDetailProps) => {
  const [newTitle, setNewTitle] = useState('');
  const rootRef = useRef<HTMLElement>(null);
  const list = useRequest(['projects', projectId, 'tasks'], () => endpoints.projects.tasks(projectId));
  const refreshKeys = [['projects', projectId, 'tasks'], ['projects', 'summaries']];

  // The board appends this panel after the project cards, so open it in view.
  // window.scrollTo rather than scrollIntoView: scrollIntoView moves the keyboard Tab start point
  // into the panel, so the first Tab after load skipped the skip link (F-10).
  useEffect(() => {
    const root = rootRef.current;
    if (root) window.scrollTo({ top: window.scrollY + root.getBoundingClientRect().top });
  }, [projectId]);

  const toggle = useMutation<ProjectChecklistItem, unknown>(
    (t) =>
      // The two kinds have separate id spaces and routes: a Task is done when its status is "Completed".
      t.kind === 'task'
        ? endpoints.tasks.update(t.id, { status: t.completed ? 'Not started' : 'Completed' })
        : endpoints.projects.updateTask(t.id, { completed: !t.completed, project_id: projectId }),
    {
      invalidate: [...refreshKeys, ['tasks']],
      success: (_r, t) => (t.completed ? 'Task reopened' : 'Task completed'),
      error: "Couldn't update the task",
    },
  );

  const add = useMutation(
    (title: string) => endpoints.projects.createTask({ project_id: projectId, title, completed: false }),
    { invalidate: refreshKeys, success: 'Project task added', error: "Couldn't add the task" },
  );

  const submit = async () => {
    const title = newTitle.trim();
    if (!title || add.isPending) return;
    const res = await add.mutate(title);
    if (res.ok) setNewTitle('');
  };

  return (
    <section className="tk-panel bd-detail" ref={rootRef} aria-label="Project tasks">
      <SectionHeader
        level={2}
        title="Project Tasks"
        actions={<Button variant="secondary" size="sm" onClick={onClose}>Close</Button>}
      />

      {list.status === 'loading' && <LoadingState label="Loading tasks…" compact />}
      {list.status === 'error' && <ErrorState compact title="Couldn't load the project's tasks" message={list.error?.userMessage} onRetry={list.reload} />}

      {list.status === 'ready' && (
        <ul className="bd-checklist">
          {(list.data ?? []).map((t) => (
            <li key={`${t.kind}-${t.id}`} className={t.completed ? 'is-done' : undefined}>
              <Checkbox checked={t.completed} onChange={() => void toggle.mutate(t)} label={<span className="tk-title">{t.title}</span>} />
            </li>
          ))}
          {(list.data ?? []).length === 0 && <li className="tk-muted">No tasks yet. Add the first one below.</li>}
        </ul>
      )}

      <form className="bd-addrow" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="New task title" hideLabel>
          <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="New task title" />
        </Field>
        <Button type="submit" variant="primary" loading={add.isPending} disabled={!newTitle.trim()}>Add</Button>
      </form>
    </section>
  );
};
