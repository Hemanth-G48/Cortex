import { useId, useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { Course, CourseWeight, Grade } from '../../services/api';
import '../courses/courses.css';

interface Props {
  open: boolean;
  courses: Course[];
  /** Preselected course (0 or undefined: the first one). */
  courseId?: number;
  /** Existing grade to edit (pre-fills the form); omit to add a grade. */
  grade?: Grade | null;
  onClose: () => void;
}

export const GradeDialog = ({ open, courses, courseId, grade, onClose }: Props) => {
  if (!open) return null;
  return <GradeForm key={grade?.id ?? 'new'} courses={courses} courseId={courseId} grade={grade ?? null} onClose={onClose} />;
};

const GradeForm = ({ courses, courseId, grade, onClose }: Omit<Props, 'open'>) => {
  const formId = useId();
  const editing = !!grade;
  const [course, setCourse] = useState<number>(grade?.course_id ?? (courseId || courses[0]?.id || 0));
  const [title, setTitle] = useState(grade?.title ?? '');
  const [earned, setEarned] = useState(grade ? String(grade.points_earned) : '');
  const [possible, setPossible] = useState(grade ? String(grade.points_possible) : '');
  const [category, setCategory] = useState(grade?.category_id != null ? String(grade.category_id) : '');
  const [formError, setFormError] = useState<string | null>(null);

  // Categories load for the chosen course only, when the dialog is open.
  const weights = useRequest<CourseWeight[]>(['grades', 'weights', course], () => endpoints.grades.weights(course), { enabled: course > 0 });
  const categories = weights.data ?? [];

  const save = useMutation(
    (b: { course_id: number; title: string; points_earned: number; points_possible: number; category_id: number | null }) =>
      grade
        ? endpoints.grades.update(grade.id, {
            course_id: b.course_id,
            assignment_id: grade.assignment_id ?? null,
            title: b.title,
            points_earned: b.points_earned,
            points_possible: b.points_possible,
            category_id: b.category_id,
            date: grade.date ?? null,
          })
        : endpoints.grades.create({ course_id: b.course_id, title: b.title, points_earned: b.points_earned, points_possible: b.points_possible, category_id: b.category_id }),
    { invalidate: [['grades']], success: (g) => (editing ? `Updated “${g.title}”` : `Added “${g.title}”`), error: "Couldn't save the grade" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!course) { setFormError('Pick a course first.'); return; }
    // Number('') is 0, so blank inputs are rejected before conversion.
    if (earned.trim() === '' || possible.trim() === '') { setFormError('Enter points earned and points possible. A blank is not zero.'); return; }
    const pe = Number(earned);
    const pp = Number(possible);
    if (Number.isNaN(pe) || Number.isNaN(pp) || pp <= 0 || pe < 0) { setFormError('Points possible must be a number greater than 0, and points earned cannot be negative.'); return; }
    setFormError(null);
    const res = await save.mutate({ course_id: course, title: title.trim() || 'Assignment', points_earned: pe, points_possible: pp, category_id: category ? Number(category) : null });
    if (res.ok) onClose();
    else setFormError('Could not save this grade. Your entry is still here; try again.');
  };

  return (
    <Dialog
      open
      title={editing ? 'Edit grade' : 'Add grade'}
      description={editing ? 'Update this score. The course grade is recalculated straight away.' : 'Record a score. It counts toward the course grade straight away.'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>{editing ? 'Save changes' : 'Add grade'}</Button>
        </>
      }
    >
      <form id={formId} className="crs-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Course" required>
          <Select value={course} onChange={(e) => { setCourse(Number(e.target.value)); setCategory(''); }}>
            <option value={0} disabled>Select course</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
        <Field label="Assignment name">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Midterm Exam" autoFocus />
        </Field>
        <div className="crs-form-row">
          <Field label="Points earned" required>
            <Input type="number" min={0} inputMode="decimal" value={earned} onChange={(e) => setEarned(e.target.value)} />
          </Field>
          <Field label="Points possible" required>
            <Input type="number" min={0} inputMode="decimal" value={possible} onChange={(e) => setPossible(e.target.value)} />
          </Field>
        </div>
        {categories.length > 0 && (
          <Field label="Category" help="Optional.">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Uncategorized</option>
              {categories.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.weight}%)</option>)}
            </Select>
          </Field>
        )}
        {formError && <p role="alert" className="crs-form-error">{formError}</p>}
      </form>
    </Dialog>
  );
};
