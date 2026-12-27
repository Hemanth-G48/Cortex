import { useState, type FormEvent } from 'react';
import { PageState } from '../../app/PageState';
import { Badge, Button, Dialog, Field, IconButton, Input, Skeleton, useConfirm } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { CourseWeight } from '../../services/api';
import '../courses/courses.css';

interface Props {
  open: boolean;
  courseId: number;
  courseTitle: string;
  onClose: () => void;
}

export const WeightsDialog = ({ open, ...rest }: Props) => (open ? <WeightsBody {...rest} /> : null);

const WeightsBody = ({ courseId, courseTitle, onClose }: Omit<Props, 'open'>) => {
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [weight, setWeight] = useState('');
  const [touched, setTouched] = useState(false);

  const list = useRequest<CourseWeight[]>(['grades', 'weights', courseId], () => endpoints.grades.weights(courseId));
  // A suggestion is only offered (never written) for a course without categories: it comes from the curriculum credits.
  const hasNone = list.status === 'ready' && (list.data?.length ?? 0) === 0;
  const enrollment = useRequest(['enrollment', 'summary'], () => endpoints.enrollment.summary(), { enabled: hasNone, retry: false });
  const suggestion = (() => {
    const subjects = enrollment.data?.subjects ?? [];
    const total = subjects.reduce((s, sub) => s + (sub.credits ?? 0), 0);
    if (!hasNone || total <= 0) return null;
    const t = courseTitle.trim().toLowerCase();
    const subject = subjects.find((s) => s.name.trim().toLowerCase() === t) ?? subjects.find((s) => t.includes(s.name.trim().toLowerCase()));
    const share = subject ? Math.round(((subject.credits ?? 0) / total) * 100) : 0;
    return subject && share > 0 ? { name: `${subject.name} (curriculum credits)`, weight: share } : null;
  })();

  const add = useMutation((b: { name: string; weight: number }) => endpoints.grades.createWeight({ course_id: courseId, name: b.name, weight: b.weight }), {
    invalidate: [['grades']],
    success: (w) => `Added the category “${w.name}”`,
    error: "Couldn't add the category",
  });
  const remove = useMutation((w: CourseWeight) => endpoints.grades.deleteWeight(w.id), {
    invalidate: [['grades']],
    success: (_r, w) => `Removed the category “${w.name}”`,
    error: "Couldn't remove the category",
  });

  const weightNum = Number(weight);
  const nameMissing = touched && !name.trim();
  const weightBad = touched && (weight.trim() === '' || Number.isNaN(weightNum) || weightNum < 0 || weightNum > 100);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!name.trim() || weight.trim() === '' || Number.isNaN(weightNum) || weightNum < 0 || weightNum > 100) return;
    const res = await add.mutate({ name: name.trim(), weight: weightNum });
    if (res.ok) { setName(''); setWeight(''); setTouched(false); }
  };
  const onRemove = async (w: CourseWeight) => {
    const ok = await confirm({ title: `Remove “${w.name}”?`, message: 'The course grade is recalculated without this category.', confirmLabel: 'Remove', tone: 'danger' });
    if (ok) await remove.mutate(w);
  };

  return (
    <Dialog
      open
      title="Weighted categories"
      description={`${courseTitle}: each category counts for a share of the course grade.`}
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>Done</Button>}
    >
      <div className="crs-form">
        <PageState request={list} what="categories" skeleton={<Skeleton height="2rem" />} empty={{ title: 'No weighted categories', description: 'Grades are averaged as points until you add categories.' }}>
          {(rows) => (
            <ul className="crs-weight-list">
              {rows.map((w) => (
                <li key={w.id} className="crs-weight">
                  <span>{w.name}</span>
                  <span className="crs-weight-end">
                    <Badge variant="outline" icon={false}>{w.weight}%</Badge>
                    <IconButton size="sm" variant="ghost" aria-label={`Remove ${w.name}`} onClick={() => void onRemove(w)}><Trash2 size={16} /></IconButton>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </PageState>
        {hasNone && suggestion && (
          <p className="crs-suggest">
            <span>Suggested from curriculum credits: {suggestion.weight}%.</span>
            <Button size="sm" loading={add.isPending} onClick={() => void add.mutate({ name: suggestion.name, weight: suggestion.weight })}>Use suggestion</Button>
          </p>
        )}
        <form className="crs-weight-form" onSubmit={(e) => void submit(e)} noValidate>
          <Field label="Category name" error={nameMissing ? 'Name the category.' : undefined}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Exams" />
          </Field>
          <Field label="Category weight" error={weightBad ? 'Use a number from 0 to 100.' : undefined}>
            <Input type="number" min={0} max={100} value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="%" />
          </Field>
          <Button type="submit" loading={add.isPending}>Add category</Button>
        </form>
      </div>
    </Dialog>
  );
};
