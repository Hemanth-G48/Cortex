import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../../hooks/useToast';
import { endpoints, type ProjectChecklistItem } from '../../services/api';

interface ProjectDetailProps {
  projectId: number;
  onClose: () => void;
}

/**
 * Drill-down view: the project's checklist (ProjectTasks and Tasks linked by project_id), toggle
 * completed, add new ProjectTask. Each kind toggles through its own route.
 */
export const ProjectDetail = ({ projectId, onClose }: ProjectDetailProps) => {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<ProjectChecklistItem[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setLoading(true);
    endpoints.projects.tasks(projectId).then(setTasks).finally(() => setLoading(false));
  }, [projectId]);

  // The vault page appends this panel after every section, so open it in view and load its tasks.
  // window.scrollTo rather than scrollIntoView: scrollIntoView moves the keyboard Tab start point
  // into the panel, so the first Tab after load skipped the skip link (F-10).
  useEffect(() => {
    const root = rootRef.current;
    if (root) window.scrollTo({ top: window.scrollY + root.getBoundingClientRect().top });
    load();
  }, [projectId, load]);

  const toggle = (t: ProjectChecklistItem) => {
    // The two kinds have separate id spaces and routes: a Task is done when its status is "Completed".
    const request: Promise<unknown> = t.kind === 'task'
      ? endpoints.tasks.update(t.id, { status: t.completed ? 'Not started' : 'Completed' })
      : endpoints.projects.updateTask(t.id, { completed: !t.completed, project_id: projectId });
    request
      .then(() => { toast(t.completed ? 'Task reopened' : 'Task completed', 'success'); load(); })
      .catch(() => toast('Could not update task', 'error'));
  };

  const add = async () => {
    if (!newTitle.trim()) return;
    try {
      await endpoints.projects.createTask({ project_id: projectId, title: newTitle, completed: false });
      toast('Project task added', 'success');
      setNewTitle('');
      load();
    } catch {
      toast('Could not add task', 'error');
    }
  };

  return (
    <div className="vault-card" style={{ marginTop: 12 }} ref={rootRef}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
        <div className="vault-heading">Project Tasks</div>
        <button className="btn-complete" onClick={onClose}>Close</button>
      </div>

      {loading && <div className="vault-muted">Loading…</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
        {tasks.map((t) => (
          <label key={`${t.kind}-${t.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={t.completed} onChange={() => toggle(t)} />
            <span style={{ textDecoration: t.completed ? 'line-through' : 'none', color: t.completed ? 'var(--vault-text-muted)' : 'var(--vault-text-primary)' }}>
              {t.title}
            </span>
          </label>
        ))}
        {tasks.length === 0 && !loading && <div className="vault-muted">No tasks yet.</div>}
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <input
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          aria-label="New task title"
          placeholder="New task title"
          style={{
            flex: 1, background: 'var(--vault-bg-main)', border: '1px solid var(--vault-border)',
            borderRadius: 6, padding: '6px 10px', color: 'var(--vault-text-primary)', fontSize: 13,
          }}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button className="btn-complete" onClick={add} disabled={!newTitle.trim()}>Add</button>
      </div>
    </div>
  );
};
