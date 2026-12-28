import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, EmptyState, FilterBar, SectionHeader, Select, Skeleton, Table, useConfirm, type Column } from '../design/ui';
import { Plus, Trash2 } from '../design/icons';
import { ExamDialog } from '../components/academics/ExamDialog';
import { daysUntil, formatDay, urgency } from '../components/academics/dueDate';
import { api, endpoints } from '../services/api';
import type { Course, Exam } from '../services/api';
import '../components/academics/academics.css';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const statusTone = (s: string) => (s === 'Completed' ? 'success' : s === 'In progress' ? 'warning' : 'neutral');

/** Exams panel (header-less). Create and delete only: the server has no `PUT /exams/{id}`, so no Edit control is rendered. */
export const Exams = () => {
  const [params, setParams] = useSearchParams();
  const courseFilter = params.get('course') ?? '';
  const confirm = useConfirm();

  const list = useRequest<Exam[]>(['exams'], () => endpoints.exams.list());
  const coursesReq = useRequest<Course[]>(['courses'], () => endpoints.courses.list());
  const courses = coursesReq.data ?? [];
  const courseName = (id: number) => courses.find((c) => c.id === id)?.title ?? '—';

  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  // No `endpoints.exams.delete` yet (change request CR-E3-1): same route the client would use.
  const remove = useMutation((e: Exam) => api.del<{ ok: boolean }>(`/exams/${e.id}`), {
    invalidate: [['exams']],
    success: (_r, e) => `Deleted “${e.title}”`,
    error: "Couldn't delete the exam",
    undo: (_r, e) => endpoints.exams.create({ title: e.title, course_id: e.course_id, date: e.date, status: e.status }),
  });
  const onDelete = async (e: Exam) => {
    const ok = await confirm({ title: `Delete “${e.title}”?`, message: 'The exam is removed from your list. You can undo right after.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    setBusyId(e.id);
    await remove.mutate(e);
    setBusyId(null);
  };

  const noCourses = coursesReq.status === 'ready' && courses.length === 0;
  const canCreate = courses.length > 0;
  const openCreate = () => setCreating(true);
  const createHint = coursesReq.status === 'error' ? "Courses didn't load: an exam needs a course" : noCourses ? 'Add a course first: an exam belongs to a course' : undefined;
  const clearCourse = () => setParams((p) => { const n = new URLSearchParams(p); n.delete('course'); return n; }, { replace: true });

  usePageActions(
    <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate} disabled={!canCreate} title={createHint}>New exam</Button>,
  );

  const columns: Column<Exam>[] = [
    { id: 'title', header: 'Exam', cell: (e) => <span className="acad-title">{e.title}</span> },
    { id: 'course', header: 'Course', width: '22%', cell: (e) => <span className="acad-muted">{courseName(e.course_id)}</span> },
    {
      id: 'date',
      header: 'Date',
      width: '270px',
      cell: (e) => {
        const past = daysUntil(e.date) < 0;
        const u = urgency(e.date, 'In');
        return (
          <div className="acad-due">
            <span className="acad-due-date">{formatDay(e.date)}</span>
            <Badge tone={past ? 'neutral' : u.tone}>{past ? 'Past' : u.label}</Badge>
          </div>
        );
      },
    },
    { id: 'status', header: 'Status', width: '130px', cell: (e) => <Badge tone={statusTone(e.status)}>{e.status}</Badge> },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '120px',
      cell: (e) => (
        <div className="acad-actions">
          <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={14} />} disabled={busyId === e.id} aria-label={`Delete ${e.title}`} onClick={() => void onDelete(e)}>
            Delete
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="acad">
      <PageState
        request={list}
        what="exams"
        skeleton={<div className="acad-groups"><Skeleton height="2rem" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>}
        empty={{
          title: 'No exams yet',
          description: canCreate ? 'Add an exam to track what is coming up.' : createHint ?? 'Loading your courses…',
          action: canCreate ? <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate}>New exam</Button> : undefined,
        }}
      >
        {(data) => {
          const shown = data.filter((e) => !courseFilter || String(e.course_id) === courseFilter).sort((a, b) => a.date.localeCompare(b.date));
          const upcoming = shown.filter((e) => daysUntil(e.date) >= 0);
          const past = shown.filter((e) => daysUntil(e.date) < 0).reverse();
          const allUpcoming = data.filter((e) => daysUntil(e.date) >= 0).sort((a, b) => a.date.localeCompare(b.date));
          const next = allUpcoming[0];
          const groups = [{ title: 'Upcoming', rows: upcoming }, { title: 'Past', rows: past }].filter((g) => g.rows.length > 0);
          return (
            <>
              <p className="acad-summary" role="status">
                <span className="acad-summary-item"><strong>{allUpcoming.length}</strong> upcoming</span>
                <span className="acad-summary-item"><strong>{data.length - allUpcoming.length}</strong> past</span>
                {next && <span className="acad-summary-item">Next: <strong>{next.title}</strong>, {urgency(next.date, 'In').label.toLowerCase()}</span>}
              </p>
              <FilterBar label="Filter exams" activeCount={courseFilter ? 1 : 0} onClear={clearCourse}>
                <Select
                  aria-label="Filter by course"
                  value={courseFilter}
                  onChange={(e) => setParams((p) => { const n = new URLSearchParams(p); if (e.target.value) n.set('course', e.target.value); else n.delete('course'); return n; }, { replace: true })}
                >
                  <option value="">All courses</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </Select>
              </FilterBar>
              {groups.length === 0 ? (
                <EmptyState compact title="No exams for this course" action={<Button onClick={clearCourse}>Clear filters</Button>} />
              ) : (
                <div className="acad-groups">
                  {groups.map((g) => (
                    <section key={g.title} className="acad-group" aria-label={g.title}>
                      <SectionHeader title={g.title} description={plural(g.rows.length, 'exam')} />
                      <Table caption={`${g.title} exams`} columns={columns} rows={g.rows} rowKey={(e) => e.id} density="comfortable" />
                    </section>
                  ))}
                </div>
              )}
            </>
          );
        }}
      </PageState>
      <ExamDialog open={creating} courses={courses} onClose={() => setCreating(false)} />
    </div>
  );
};
