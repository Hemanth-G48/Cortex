import { useMemo, useState } from 'react';
import { Badge, Button, FilterBar, LoadingState, SearchInput, SectionHeader, Select, Skeleton, StatCard } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Task } from '../services/api';
import { TaskList } from '../components/taskmanager/TaskList';
import { TaskCreateModal } from '../components/vault/TaskCreateModal';
import { PRIORITIES, isDone, matchesDue, sortTasks, type DueFilter, type TaskSort } from '../components/taskmanager/taskUtils';
import '../components/taskmanager/tasks.css';

// Vault captures are read-only notes, not tasks: they carry no status, priority or owner. Copy names no promote action (default applied by the orchestrator, owner not yet decided: D-P7-09).
type VaultCapture = { id: string; title: string };

const TasksSkeleton = () => (
  <div className="tk-page" aria-busy="true">
    <LoadingState label="Loading tasks…" compact />
    <div className="tk-stats">{[0, 1, 2, 3].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="tk-panel tk-skeleton-rows">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height="1.25rem" width={`${92 - i * 9}%`} />)}</div>
  </div>
);

/** Tasks tab content (header-less: the hub owns the page header; "New task" is put in its actions slot). */
export const Tasks = () => {
  const tasks = useRequest(['tasks'], () => endpoints.tasks.list());
  const projects = useRequest(['projects'], () => endpoints.projects.list());
  // Defect #34: tasks parsed from the vault's daily note are shown read-only. Best-effort: no vault means no section.
  const captures = useRequest<VaultCapture[]>(['kb', 'daily-notes', 'today'], async () => {
    const today = await endpoints.kb.dailyNotes.today().catch(() => null);
    return (today?.documents ?? []).map((d) => ({ id: `vault-${d.id}`, title: d.title ?? 'Untitled capture' }));
  });

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [priority, setPriority] = useState('all');
  const [due, setDue] = useState<DueFilter>('any');
  const [projectFilter, setProjectFilter] = useState('all');
  const [sort, setSort] = useState<TaskSort>('due');
  const [dialog, setDialog] = useState<{ task: Task | null } | null>(null);

  const openNew = () => setDialog({ task: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New task</Button>);

  const projectList = useMemo(() => projects.data ?? [], [projects.data]);
  const projectNames = useMemo(() => Object.fromEntries(projectList.map((p) => [p.id, p.name])) as Record<number, string>, [projectList]);

  const q = search.trim().toLowerCase();
  const activeFilters = (q ? 1 : 0) + (status !== 'all' ? 1 : 0) + (priority !== 'all' ? 1 : 0) + (due !== 'any' ? 1 : 0) + (projectFilter !== 'all' ? 1 : 0);
  const clear = () => { setSearch(''); setStatus('all'); setPriority('all'); setDue('any'); setProjectFilter('all'); };

  const filterTasks = (all: Task[]) =>
    sortTasks(
      all.filter((t) => {
        if (status === 'pending' && isDone(t)) return false;
        if (status === 'completed' && !isDone(t)) return false;
        if (priority !== 'all' && (t.priority_tag ?? '').toLowerCase() !== priority) return false;
        if (!matchesDue(t, due)) return false;
        if (projectFilter === 'none' && t.project_id != null) return false;
        if (projectFilter !== 'all' && projectFilter !== 'none' && String(t.project_id) !== projectFilter) return false;
        if (q && !t.title.toLowerCase().includes(q) && !(t.subject_tag ?? '').toLowerCase().includes(q)) return false;
        return true;
      }),
      sort,
    );

  const filteredCaptures = (captures.data ?? []).filter((t) => !q || t.title.toLowerCase().includes(q));

  return (
    <div className="tk-page">
      <PageState
        request={tasks}
        what="tasks"
        skeleton={<TasksSkeleton />}
        empty={{
          title: 'No tasks yet',
          description: 'Capture what you need to do. Tasks can be linked to a project and dragged onto the calendar to block time.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New task</Button>,
        }}
      >
        {(all) => {
          // Tiles count real tasks only; captures are not tasks.
          const pending = all.filter((t) => !isDone(t)).length;
          const overdue = all.filter((t) => matchesDue(t, 'overdue')).length;
          const visible = filterTasks(all);
          return (
            <>
              <div className="tk-stats">
                <StatCard label="Total" value={all.length} />
                <StatCard label="Pending" value={pending} />
                <StatCard label="Completed" value={all.length - pending} />
                <StatCard label="Overdue" value={overdue} hint={overdue > 0 ? 'Past their due date' : 'Nothing overdue'} />
              </div>

              <FilterBar
                label="Filter tasks"
                search={<SearchInput aria-label="Search tasks" data-page-search placeholder="Search tasks…" value={search} onValueChange={setSearch} />}
                activeCount={activeFilters}
                onClear={clear}
                actions={
                  <Select aria-label="Sort tasks" value={sort} onChange={(e) => setSort(e.target.value as TaskSort)}>
                    <option value="due">Sort: due date</option>
                    <option value="priority">Sort: priority</option>
                    <option value="title">Sort: title</option>
                  </Select>
                }
              >
                <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="all">All statuses</option>
                  <option value="pending">Pending</option>
                  <option value="completed">Completed</option>
                </Select>
                <Select aria-label="Filter by priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
                  <option value="all">All priorities</option>
                  {PRIORITIES.map((p) => <option key={p} value={p.toLowerCase()}>{p}</option>)}
                </Select>
                <Select aria-label="Filter by due date" value={due} onChange={(e) => setDue(e.target.value as DueFilter)}>
                  <option value="any">Any due date</option>
                  <option value="overdue">Overdue</option>
                  <option value="today">Due today</option>
                  <option value="week">Next 7 days</option>
                  <option value="none">No due date</option>
                </Select>
                <Select aria-label="Filter by project" value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
                  <option value="all">All projects</option>
                  <option value="none">No project</option>
                  {projectList.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
                </Select>
              </FilterBar>

              <p className="tk-muted" role="status">
                {activeFilters > 0 ? `Showing ${visible.length} of ${all.length} tasks` : `${all.length} ${all.length === 1 ? 'task' : 'tasks'}`}
              </p>

              <TaskList
                tasks={visible}
                projectNames={projectNames}
                filtered={activeFilters > 0}
                onEdit={(task) => setDialog({ task })}
              />
            </>
          );
        }}
      </PageState>

      {filteredCaptures.length > 0 && (
        <section className="tk-panel" aria-label="Captured today from your vault">
          <SectionHeader level={2} title="Captured today" actions={<Badge tone="neutral" variant="outline" icon={false}>Read-only</Badge>} />
          <p className="tk-note">From your vault&apos;s daily note. Not counted in the totals above.</p>
          <ul className="tk-captures">
            {filteredCaptures.map((t) => <li key={t.id}>{t.title}</li>)}
          </ul>
        </section>
      )}

      {dialog && (
        <TaskCreateModal
          projects={projectList}
          task={dialog.task}
          onClose={() => setDialog(null)}
          onSaved={() => setDialog(null)}
        />
      )}
    </div>
  );
};
