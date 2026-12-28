import { Link } from 'react-router-dom';
import { Badge, IconButton, Menu } from '../../design/ui';
import { Ellipsis } from '../../design/icons';
import type { Course } from '../../services/api';
import { isSecondBrain, plural, SOURCE_LABEL, sourceOf, statusTone } from './courseSource';
import './courses.css';

interface Props {
  course: Course;
  onEdit: (course: Course) => void;
  onDelete: (course: Course) => void;
}

/** One course. The title is the link; its hit area covers the whole card, so the menu sits above it. */
export const CourseCard = ({ course, onEdit, onDelete }: Props) => {
  const sb = isSecondBrain(course);
  // For Second Brain subjects the useful number is the linked-note count (`total_assignments` mirrors it for legacy rows).
  const notes = course.kb_document_count ?? (sb ? course.total_assignments : null);
  const accent = course.color ? ({ '--crs-accent': course.color } as React.CSSProperties) : undefined;
  const hasWork = notes == null && course.total_assignments > 0;
  const done = Math.min(100, Math.max(0, course.progress_percentage ?? 0));

  return (
    <article className={`crs-card${course.color ? ' has-accent' : ''}`} style={accent}>
      <div className="crs-card-top">
        <h3 className="crs-card-title">
          <Link to={`/courses/${course.id}`} className="crs-card-link">{course.title}</Link>
        </h3>
        <Badge tone={statusTone(course.status)}>{course.status}</Badge>
      </div>
      {course.description && <p className="crs-card-desc">{course.description}</p>}
      <p className="crs-card-stats">
        {notes != null ? (
          <span>{plural(notes, 'note')}</span>
        ) : (
          <>
            <span>Assignments {course.current_assignment}/{course.total_assignments}</span>
            <span>Exams {course.next_exam ?? 0}/{course.total_exams}</span>
          </>
        )}
      </p>
      {hasWork && (
        <div className="crs-card-progress">
          <progress className="crs-progress" value={done} max={100} aria-label={`${course.title} assignment progress`} />
          <span className="crs-progress-text">{Math.round(done)}% done</span>
        </div>
      )}
      <div className="crs-card-foot">
        <Badge variant="outline" icon={false}>{SOURCE_LABEL[sourceOf(course)]}</Badge>
        <span className="crs-card-menu">
          <Menu
            label={`Actions for ${course.title}`}
            placement="bottom-end"
            trigger={(t) => (
              <IconButton {...t} size="sm" aria-label={`More actions for ${course.title}`}>
                <Ellipsis size={16} aria-hidden="true" />
              </IconButton>
            )}
            items={[
              { id: 'edit', label: 'Edit', onSelect: () => onEdit(course) },
              { id: 'delete', label: 'Delete', danger: true, onSelect: () => onDelete(course) },
            ]}
          />
        </span>
      </div>
    </article>
  );
};
