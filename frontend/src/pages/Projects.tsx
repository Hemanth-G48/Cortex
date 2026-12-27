import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, FilterBar, LoadingState, SearchInput, Select, Skeleton, StatCard, useConfirm } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { Project, ProjectSummary } from '../services/api';
import { ProjectModal } from '../components/vault/ProjectModal';
import { deadlineBadge, statusTone, STATUSES } from '../components/taskmanager/taskUtils';
import '../components/taskmanager/tasks.css';

const ProjectsSkeleton = () => (
  <div className="tk-page" aria-busy="true">
    <LoadingState label="Loading projects…" compact />
    <div className="tk-stats">{[0, 1, 2].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="pj-grid">{[0, 1, 2].map((i) => <div key={i} className="tk-panel tk-skeleton-rows"><Skeleton height="1.25rem" width="60%" /><Skeleton height="0.875rem" /><Skeleton height="0.5rem" /></div>)}</div>
  </div>
);

/** Projects tab content: header-less ("New project" lives in the hub header). */
export const Projects = () => {
  const confirm = useConfirm();
  const projects = useRequest(['projects'], () => endpoints.projects.list());
  // Task counts come from the batch summary. On failure show no count, not 0.
  const summaries = useRequest<Record<string, ProjectSummary>>(['projects', 'summaries'], () => endpoints.projects.summaries().catch(() => ({})));
  const [dialog, setDialog] = useState<{ project: Project | null } | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');

  const openNew = () => setDialog({ project: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New project</Button>);

  const remove = useMutation((p: Project) => endpoints.projects.delete(p.id), {
    invalidate: [['projects'], ['tasks']], success: 'Project deleted', error: "Couldn't delete the project",
  });
  const handleDelete = async (p: Project) => {
    const ok = await confirm({ title: `Delete “${p.name}”?`, message: 'This permanently removes the project. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (ok) await remove.mutate(p);
  };

  const q = search.trim().toLowerCase();
  const activeFilters = (q ? 1 : 0) + (status !== 'all' ? 1 : 0);
  const sums = useMemo(() => summaries.data ?? {}, [summaries.data]);

  return (
    <div className="tk-page">
      <PageState
        request={projects}
        what="projects"
        skeleton={<ProjectsSkeleton />}
        empty={{
          title: 'No projects yet',
          description: 'Create a project to group related tasks and track how far along they are.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>+ New Project</Button>,
        }}
      >
        {(all) => {
          const active = all.filter((p) => p.status !== 'Completed').length;
          const visible = all.filter((p) => (status === 'all' || p.status === status) && (!q || p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q)));
          return (
            <>
              <div className="tk-stats">
                <StatCard label="Total projects" value={all.length} />
                <StatCard label="Active" value={active} />
                <StatCard label="Completed" value={all.length - active} />
              </div>

              <FilterBar
                label="Filter projects"
                search={<SearchInput aria-label="Search projects" data-page-search placeholder="Search projects…" value={search} onValueChange={setSearch} />}
                activeCount={activeFilters}
                onClear={() => { setSearch(''); setStatus('all'); }}
              >
                <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="all">All statuses</option>
                  {STATUSES.map((s) => <option key={s}>{s}</option>)}
                </Select>
              </FilterBar>

              {visible.length === 0 ? (
                <p className="tk-panel tk-empty-filter tk-muted" role="status">No projects match these filters.</p>
              ) : (
                <ul className="pj-grid" aria-label="Projects">
                  {visible.map((p) => {
                    const s = sums[p.id];
                    const done = s ? s.total_tasks - s.incomplete_tasks : 0;
                    const pct = s && s.total_tasks > 0 ? Math.round((done / s.total_tasks) * 100) : 0;
                    const dl = deadlineBadge(s?.deadline_status);
                    return (
                      <li key={p.id} className="tk-panel pj-card">
                        <div className="pj-card-head">
                          <h2 className="ds-title-card pj-name" id={`pj-name-${p.id}`}>
                            {/* Defect #27: the card opens the project's task drill-down on the Board tab. */}
                            <Link to={`/projects?tab=board&project=${p.id}`} className="pj-link">{p.name}</Link>
                          </h2>
                          <Badge tone={statusTone(p.status)} variant="outline">{p.status}</Badge>
                        </div>
                        {p.description && <p className="pj-desc">{p.description}</p>}
                        <div className="pj-meta">
                          {p.deadline && <span className="tk-due">Deadline {p.deadline}</span>}
                          {dl && <Badge tone={dl.tone}>{dl.text}</Badge>}
                        </div>
                        {s && (
                          <div className="pj-progress-wrap">
                            <div
                              className="tk-progress"
                              role="progressbar"
                              aria-label={`${p.name} task progress`}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={pct}
                            >
                              <span className="tk-progress-fill" style={{ '--tk-pct': `${pct}%` } as React.CSSProperties} />
                            </div>
                            <span className="tk-muted">{done} of {s.total_tasks} tasks done</span>
                          </div>
                        )}
                        <div className="pj-actions">
                          <Button variant="ghost" size="sm" aria-describedby={`pj-name-${p.id}`} onClick={() => setDialog({ project: p })}>Edit</Button>
                          <Button variant="ghost" size="sm" aria-describedby={`pj-name-${p.id}`} onClick={() => void handleDelete(p)}>Delete</Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          );
        }}
      </PageState>

      {dialog && <ProjectModal project={dialog.project} onClose={() => setDialog(null)} onSaved={() => setDialog(null)} />}
    </div>
  );
};
