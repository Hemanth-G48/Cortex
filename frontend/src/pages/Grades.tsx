import { useEffect, useMemo, useState } from 'react';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, ChartContainer, EmptyState, Field, Input, Pagination, SectionHeader, Select, Skeleton, StatCard, Table, useConfirm, type Column, type Tone } from '../design/ui';
import { Plus } from '../design/icons';
import { CourseDialog } from '../components/courses/CourseDialog';
import { plural } from '../components/courses/courseSource';
import { GradeDialog } from '../components/grades/GradeDialog';
import { GradeTrendChart } from '../components/shared/GradeTrendChart';
import { PASS_PCT, gradePercent } from '../utils/gradeMath';
import { WeightsDialog } from '../components/grades/WeightsDialog';
import { endpoints } from '../services/api';
import type { Course, GPACourse, GPAResponse, Grade, KbMastery } from '../services/api';
import '../components/courses/courses.css';

const letterTone = (letter: string | null): Tone => (!letter ? 'neutral' : letter.startsWith('A') ? 'success' : letter.startsWith('B') ? 'info' : letter.startsWith('C') ? 'warning' : 'danger');
const gpaBand = (gpa: number): { tone: Tone; label: string } =>
  gpa >= 3.5 ? { tone: 'success', label: 'Strong' } : gpa >= 3.0 ? { tone: 'warning', label: 'Steady' } : { tone: 'danger', label: 'Needs attention' };

const COURSE_PAGE_SIZE = 10;
const inRange = (n: number) => !Number.isNaN(n) && n >= 0 && n <= 100;
const useDebounced = <T,>(value: T, ms: number): T => {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
};

/** Grades tab (header-less: the hub's Page owns the h1). */
export const Grades = () => {
  const confirm = useConfirm();
  const gpa = useRequest<GPAResponse>(['grades', 'gpa'], () => endpoints.grades.gpa());
  const grades = useRequest<Grade[]>(['grades', 'list'], () => endpoints.grades.list());
  const coursesReq = useRequest<Course[]>(['courses'], () => endpoints.courses.list());
  // Vault mastery is a bonus signal: when it cannot load, the figure is simply left out (best-effort).
  const mastery = useRequest<KbMastery | null>(['kb', 'mastery'], () => endpoints.kb.mastery().catch(() => null), { retry: false });
  const courses = useMemo(() => coursesReq.data ?? [], [coursesReq.data]);

  const [trendCourse, setTrendCourse] = useState<number | null>(null);
  const [coursePage, setCoursePage] = useState(1);
  const [newCourse, setNewCourse] = useState(false);
  const [gradeFor, setGradeFor] = useState<{ open: boolean; courseId?: number; grade?: Grade | null }>({ open: false });
  const [weightsFor, setWeightsFor] = useState<GPACourse | null>(null);

  const gpaCourses = gpa.data?.courses;
  const activeId = trendCourse !== null && gpaCourses?.some((c) => c.course_id === trendCourse) ? trendCourse : (gpaCourses?.[0]?.course_id ?? null);
  const active = gpaCourses?.find((c) => c.course_id === activeId) ?? null;
  const trendGrades = useMemo(() => (grades.data ?? []).filter((g) => g.course_id === activeId), [grades.data, activeId]);

  const removeGrade = useMutation((g: Grade) => endpoints.grades.delete(g.id), {
    invalidate: [['grades']],
    success: (_r, g) => `Deleted “${g.title}”`,
    error: "Couldn't delete the grade",
    // The server has no restore: Undo records the same grade again (new id).
    undo: (_r, g) => endpoints.grades.create({ course_id: g.course_id, assignment_id: g.assignment_id, title: g.title, points_earned: g.points_earned, points_possible: g.points_possible, category_id: g.category_id, date: g.date }),
  });
  const onDeleteGrade = async (g: Grade) => {
    const ok = await confirm({ title: `Delete “${g.title}”?`, message: 'The course grade is recalculated without it. You can undo right after.', confirmLabel: 'Delete', tone: 'danger' });
    if (ok) await removeGrade.mutate(g);
  };

  // What do I need on the final? Inputs are validated here; the server does the arithmetic (debounced, one call per settled value).
  const [predict, setPredict] = useState({ current: '85', weight: '30', desired: '90' });
  const settled = useDebounced(predict, 300);
  const nums = { current: Number(settled.current), weight: Number(settled.weight), desired: Number(settled.desired) };
  const valid = settled.current !== '' && settled.weight !== '' && settled.desired !== '' && inRange(nums.current) && inRange(nums.weight) && inRange(nums.desired);
  const needed = useRequest<number>(
    ['grades', 'needed', nums.current, nums.weight, nums.desired],
    () => endpoints.grades.neededOnFinal({ current_pct: nums.current, final_weight_pct: nums.weight, desired_pct: nums.desired }).then((r) => r.needed_pct),
    { enabled: valid, keepPreviousData: true, retry: false, ephemeral: true },
  );
  const neededPct = valid ? needed.data : undefined;
  const bad = (v: string) => v !== '' && !inRange(Number(v));

  const hasCourses = courses.length > 0;
  usePageActions(
    <>
      <Button disabled={!hasCourses} title={hasCourses ? undefined : 'Add a course first'} onClick={() => setGradeFor({ open: true })}>Add grade</Button>
      <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setNewCourse(true)}>New course</Button>
    </>,
  );

  const columns: Column<GPACourse>[] = [
    {
      id: 'course',
      header: 'Course',
      cell: (c) => (
        <button type="button" className="crs-course-btn" aria-pressed={c.course_id === activeId} onClick={() => setTrendCourse(c.course_id)} aria-label={`Show the grade trend for ${c.title}`}>
          {c.title}
        </button>
      ),
    },
    { id: 'credits', header: 'Credits', numeric: true, width: '6rem', cell: (c) => c.credits || '—' },
    {
      id: 'pct',
      header: 'Grade',
      width: '10rem',
      cell: (c) =>
        c.percentage !== null ? (
          <span className="crs-pct">
            <progress className="crs-progress" value={Math.min(c.percentage, 100)} max={100} aria-label={`${c.title} grade`} />
            <span>{c.percentage}%</span>
          </span>
        ) : (
          <span className="crs-muted">No grades yet</span>
        ),
    },
    { id: 'letter', header: 'Letter', width: '6rem', cell: (c) => (c.letter_grade ? <Badge tone={letterTone(c.letter_grade)} icon={false}>{c.letter_grade}</Badge> : '—') },
    { id: 'points', header: 'GPA points', numeric: true, width: '7rem', cell: (c) => (c.percentage !== null ? (c.gpa ?? 0).toFixed(1) : '—') },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '13rem',
      cell: (c) => (
        <div className="crs-actions">
          <Button size="sm" variant="ghost" aria-label={`Add a grade for ${c.title}`} onClick={() => setGradeFor({ open: true, courseId: c.course_id })}>Add grade</Button>
          <Button size="sm" variant="ghost" aria-label={`Weights for ${c.title}`} onClick={() => setWeightsFor(c)}>Weights</Button>
        </div>
      ),
    },
  ];

  const gradeColumns: Column<Grade>[] = [
    { id: 'title', header: 'Grade', cell: (g) => <span className="crs-cell-title">{g.title}</span> },
    { id: 'score', header: 'Score', numeric: true, width: '8rem', cell: (g) => `${g.points_earned}/${g.points_possible}` },
    {
      id: 'pct',
      header: 'Percent',
      width: '11rem',
      cell: (g) => {
        const p = gradePercent(g);
        return p === null ? '—' : <span className="crs-time"><span>{Math.round(p)}%</span><Badge tone={p >= PASS_PCT ? 'success' : 'danger'}>{p >= PASS_PCT ? 'Passing' : 'Below pass'}</Badge></span>;
      },
    },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '13rem',
      cell: (g) => (
        <div className="crs-actions">
          <Button size="sm" variant="ghost" aria-label={`Edit ${g.title}`} onClick={() => setGradeFor({ open: true, courseId: g.course_id, grade: g })}>Edit</Button>
          <Button size="sm" variant="ghost" aria-label={`Delete ${g.title}`} onClick={() => void onDeleteGrade(g)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="crs">
      <PageState
        request={gpa}
        what="grades"
        skeleton={<div className="crs-stats"><Skeleton height="5rem" /><Skeleton height="5rem" /><Skeleton height="5rem" /></div>}
        isEmpty={(d) => d.courses.length === 0}
        empty={{
          title: 'No courses yet',
          description: 'Add a course and some grades to see your GPA here.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setNewCourse(true)}>New course</Button>,
        }}
      >
        {(data) => {
          const graded = data.courses.filter((c) => c.percentage !== null).length;
          const m = mastery.data;
          const band = data.gpa !== null ? gpaBand(data.gpa) : null;
          const coursePageCount = Math.max(1, Math.ceil(data.courses.length / COURSE_PAGE_SIZE));
          const shownPage = Math.min(coursePage, coursePageCount);
          const courseRows = data.courses.slice((shownPage - 1) * COURSE_PAGE_SIZE, shownPage * COURSE_PAGE_SIZE);
          return (
            <>
              <div className="crs-stats">
                <StatCard label="Cumulative GPA" value={data.gpa !== null ? data.gpa.toFixed(2) : '—'} hint={band ? <Badge tone={band.tone}>{band.label}</Badge> : 'No grades recorded yet'} />
                <StatCard label="Courses graded" value={`${graded} of ${courses.length || data.courses.length}`} hint={`${plural(graded, 'course')} with grades`} />
                {m && m.topics_total > 0 && <StatCard label="Vault mastery" value={`${m.score_pct}%`} hint={`across ${plural(m.topics_total, 'topic')} · ${m.hours_logged}h logged`} />}
              </div>

              <section className="crs-panel" aria-label="Course grades">
                <SectionHeader title="Courses" description="Select a course to see its trend." />
                <Table caption="Course grades" columns={columns} rows={courseRows} rowKey={(c) => c.course_id} density="comfortable" />
                {data.courses.length > COURSE_PAGE_SIZE && (
                  <Pagination
                    page={shownPage}
                    pageCount={coursePageCount}
                    onPageChange={setCoursePage}
                    summary={`Showing ${(shownPage - 1) * COURSE_PAGE_SIZE + 1}–${Math.min(data.courses.length, shownPage * COURSE_PAGE_SIZE)} of ${data.courses.length} courses`}
                  />
                )}
              </section>

              {active && (
                <ChartContainer
                  title={`Grade trend: ${active.title}`}
                  summary={trendGrades.length === 0 ? 'No graded items yet for this course.' : `${plural(trendGrades.length, 'graded item')}; the dashed line marks the ${PASS_PCT}% pass mark.`}
                  height={180}
                  actions={
                    <Select aria-label="Trend course" value={activeId ?? ''} onChange={(e) => setTrendCourse(Number(e.target.value))}>
                      {data.courses.map((c) => <option key={c.course_id} value={c.course_id}>{c.title}</option>)}
                    </Select>
                  }
                >
                  <GradeTrendChart grades={trendGrades} height={180} />
                </ChartContainer>
              )}
              {active && trendGrades.length > 0 && <Table caption={`Grades for ${active.title}`} columns={gradeColumns} rows={trendGrades} rowKey={(g) => g.id} density="comfortable" />}
              {active && trendGrades.length === 0 && (
                <EmptyState compact title="No grades for this course yet" action={<Button onClick={() => setGradeFor({ open: true, courseId: active.course_id })}>Add grade</Button>} />
              )}
            </>
          );
        }}
      </PageState>

      <section className="crs-panel" aria-label="Grade predictor">
        <SectionHeader title="Grade predictor" description="What grade do I need on the final exam?" />
        <div className="crs-predict">
          <Field label="Current grade (%)" error={bad(predict.current) ? 'Use a number from 0 to 100.' : undefined}>
            <Input type="number" min={0} max={100} value={predict.current} onChange={(e) => setPredict((p) => ({ ...p, current: e.target.value }))} />
          </Field>
          <Field label="Final exam weight (%)" error={bad(predict.weight) ? 'Use a number from 0 to 100.' : undefined}>
            <Input type="number" min={0} max={100} value={predict.weight} onChange={(e) => setPredict((p) => ({ ...p, weight: e.target.value }))} />
          </Field>
          <Field label="Desired final grade (%)" error={bad(predict.desired) ? 'Use a number from 0 to 100.' : undefined}>
            <Input type="number" min={0} max={100} value={predict.desired} onChange={(e) => setPredict((p) => ({ ...p, desired: e.target.value }))} />
          </Field>
        </div>
        <p className="crs-needed" role="status">
          <span>You need at least</span>
          <span className="crs-needed-value">{neededPct !== undefined ? `${neededPct.toFixed(1)}%` : '—'}</span>
          <span>on your final exam.</span>
          {neededPct !== undefined && neededPct > 100 && <Badge tone="danger">Not achievable. Aim higher now!</Badge>}
          {valid && needed.status === 'error' && <Badge tone="warning">Couldn't calculate. Try again.</Badge>}
        </p>
      </section>

      <CourseDialog open={newCourse} onClose={() => setNewCourse(false)} />
      <GradeDialog
        key={gradeFor.grade ? `grade-${gradeFor.grade.id}` : gradeFor.courseId ?? 'any'}
        open={gradeFor.open}
        courses={courses}
        courseId={gradeFor.courseId}
        grade={gradeFor.grade}
        onClose={() => setGradeFor({ open: false })}
      />
      <WeightsDialog open={!!weightsFor} courseId={weightsFor?.course_id ?? 0} courseTitle={weightsFor?.title ?? ''} onClose={() => setWeightsFor(null)} />
    </div>
  );
};
