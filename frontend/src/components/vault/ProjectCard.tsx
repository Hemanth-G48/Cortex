import { Badge, Button } from '../../design/ui';
import type { Project, ProjectSummary } from '../../services/api';
import { EditIcon } from './EditIcon';
import { deadlineBadge, statusTone } from '../taskmanager/taskUtils';
import '../taskmanager/tasks.css';

interface ProjectCardProps {
  project: Project;
  summary: ProjectSummary;
  onEdit: (project: Project) => void;
  onDrill?: (project: Project) => void;
  /** The drill-down for this project is open. */
  active?: boolean;
}

/** Board project card: name, status, task counts, deadline badge, edit, drill-down. */
export const ProjectCard = ({ project, summary, onEdit, onDrill, active = false }: ProjectCardProps) => {
  const dl = deadlineBadge(summary.deadline_status);
  const done = summary.total_tasks - summary.incomplete_tasks;
  const pct = summary.total_tasks > 0 ? Math.round((done / summary.total_tasks) * 100) : 0;
  return (
    <li className="tk-panel bd-project">
      <div className="pj-card-head">
        <h3 className="ds-title-card pj-name">{project.name}</h3>
        <EditIcon onClick={() => onEdit(project)} title={`Edit ${project.name}`} />
      </div>
      <div className="pj-meta">
        <Badge tone={statusTone(project.status)} variant="outline">{project.status}</Badge>
        {dl && dl.text !== project.status && <Badge tone={dl.tone}>{dl.text}</Badge>}
      </div>
      <div className="pj-progress-wrap">
        <div className="tk-progress" role="progressbar" aria-label={`${project.name} task progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span className="tk-progress-fill" style={{ '--tk-pct': `${pct}%` } as React.CSSProperties} />
        </div>
        <span className="tk-muted">Total related tasks: {summary.total_tasks} · Incomplete: {summary.incomplete_tasks}</span>
      </div>
      {onDrill && (
        <div className="pj-actions">
          <Button variant="secondary" size="sm" aria-label={`View tasks for ${project.name}`} aria-pressed={active} onClick={() => onDrill(project)}>
            View tasks
          </Button>
        </div>
      )}
    </li>
  );
};
