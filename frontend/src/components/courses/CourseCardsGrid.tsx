import { SectionHeader } from '../../design/ui';
import type { Course } from '../../services/api';
import { CourseCard } from './CourseCard';
import { plural } from './courseSource';
import './courses.css';

interface Props {
  courses: Course[];
  title: string;
  /** Shown when the group is empty so the user knows why and what to do. */
  emptyHint?: string;
  onEdit: (course: Course) => void;
  onDelete: (course: Course) => void;
}

/** A source group: a heading, the count, then every card in a wrapping grid (no sideways scrolling). */
export const CourseCardsGrid = ({ courses, title, emptyHint, onEdit, onDelete }: Props) => (
  <section className="crs-group" data-testid={`course-group-${title.toLowerCase().replace(/\s+/g, '-')}`}>
    <SectionHeader title={title} description={plural(courses.length, 'course')} />
    {courses.length === 0 ? (
      emptyHint ? <p className="crs-hint">{emptyHint}</p> : null
    ) : (
      <div className="crs-grid">
        {courses.map((c) => <CourseCard key={c.id} course={c} onEdit={onEdit} onDelete={onDelete} />)}
      </div>
    )}
  </section>
);
