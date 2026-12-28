import { Badge, Button, cx } from '../../design/ui';
import type { Task } from '../../services/api';
import { EditIcon } from './EditIcon';
import { isDone, statusTone } from '../taskmanager/taskUtils';
import '../taskmanager/tasks.css';

interface TaskCardProps {
  task: Task;
  /** Optional associated project name, shown under the title. */
  projectName?: string;
  /** Mark this task completed. */
  onComplete: (taskId: number) => void;
  /** Open the edit dialog pre-filled for this task. */
  onEdit?: (task: Task) => void;
}

/** Board task row: title, project, status badge (text + tone), edit, mark-complete. */
export const TaskCard = ({ task, projectName, onComplete, onEdit }: TaskCardProps) => {
  const done = isDone(task);
  return (
    <li className={cx('bd-task', done && 'is-done')}>
      <div className="bd-task-main">
        <span className="bd-task-title">{task.title}</span>
        {projectName && <span className="tk-muted">{projectName}</span>}
      </div>
      <div className="bd-task-side">
        <Badge tone={statusTone(task.status)} variant="outline">{task.status}</Badge>
        {onEdit && <EditIcon onClick={() => onEdit(task)} title={`Edit ${task.title}`} />}
        <Button variant={done ? 'ghost' : 'secondary'} size="sm" disabled={done} aria-label={done ? `${task.title} is done` : `Mark ${task.title} as completed`} onClick={() => onComplete(task.id)}>
          {done ? 'Done' : 'Mark as completed'}
        </Button>
      </div>
    </li>
  );
};
