import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { errorText } from '../data/errors';
import { Badge, Button, EmptyState, FilterBar, IconButton, Menu, SearchInput, SectionHeader, Select, Skeleton, Table, TabPanel, Tabs, useConfirm, useToast, type Column } from '../design/ui';
import { Calendar, Ellipsis, Plus } from '../design/icons';
import { AssignmentDialog } from '../components/academics/AssignmentDialog';
import { daysUntil, formatDay, urgency } from '../utils/dueDate';
import { endpoints } from '../services/api';
import type { Assignment, Course } from '../services/api';
import '../components/academics/academics.css';

type View = 'current' | 'course' | 'type' | 'completed';

const VIEWS: { id: View; label: string }[] = [
  { id: 'current', label: 'Current' },
  { id: 'course', label: 'By course' },
  { id: 'type', label: 'By type' },
  { id: 'completed', label: 'Completed' },
];

const ATTACH_EXT = ['.pdf', '.docx', '.txt', '.png', '.jpg', '.jpeg'];
const isDone = (a: Assignment) => a.status === 'Completed';
const byDue = (a: Assignment, b: Assignment) => a.due_date.localeCompare(b.due_date) || a.title.localeCompare(b.title);
const statusTone = (s: string) => (s === 'Completed' ? 'success' : s === 'In progress' ? 'warning' : 'neutral');
// One call site for status writes: "Completed" has its own endpoint, everything else goes through /status.
const writeStatus = (id: number, status: string) => (status === 'Completed' ? endpoints.assignments.complete(id) : endpoints.assignments.setStatus(id, status));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Assignments panel (header-less: the hub's Page owns the h1). */
export const Assignments = () => {
  const [params, setParams] = useSearchParams();
  const view: View = VIEWS.find((v) => v.id === params.get('list'))?.id ?? 'current';
  const courseFilter = params.get('course') ?? '';
  const q = params.get('q') ?? '';
  const { toast } = useToast();
  const confirm = useConfirm();

  const list = useRequest<Assignment[]>(['assignments'], () => endpoints.assignments.list());
  const coursesReq = useRequest<Course[]>(['courses'], () => endpoints.courses.list());
  const courses = coursesReq.data ?? [];
  const courseName = (id: number | null | undefined) => (id ? courses.find((c) => c.id === id)?.title ?? '—' : 'No course');

  const [dialog, setDialog] = useState<{ open: boolean; editing: Assignment | null }>({ open: false, editing: null });
  const [busyId, setBusyId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attachFor = useRef<Assignment | null>(null);

  const setParam = (key: string, value: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  const clearFilters = () =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete('q');
      next.delete('course');
      return next;
    }, { replace: true });

  const setStatus = useMutation(
    ({ a, status }: { a: Assignment; status: string }) => writeStatus(a.id, status),
    {
      invalidate: [['assignments']],
      optimistic: { key: ['assignments'], update: (prev: Assignment[], { a, status }) => prev.map((x) => (x.id === a.id ? { ...x, status } : x)) },
      success: (_r, { a, status }) => (status === 'Completed' ? `Completed “${a.title}”` : `Reopened “${a.title}”`),
      error: "Couldn't update the assignment",
      undo: (_r, { a }) => writeStatus(a.id, a.status),
    },
  );
  const remove = useMutation((a: Assignment) => endpoints.assignments.delete(a.id), {
    invalidate: [['assignments']],
    success: (_r, a) => `Deleted “${a.title}”`,
    error: "Couldn't delete the assignment",
    // The server has no restore: Undo re-creates the same record (new id, same fields and attachment link).
    undo: (_r, a) =>
      endpoints.assignments.create({ title: a.title, description: a.description, course_id: a.course_id, due_date: a.due_date, status: a.status, type: a.type, type_color: a.type_color, time_estimate: a.time_estimate, file_url: a.file_url }),
  });
  const attach = useMutation(({ a, file }: { a: Assignment; file: File }) => endpoints.assignments.attach(a.id, file), {
    invalidate: [['assignments']],
    success: (_r, { a }) => `Attached the file to “${a.title}”`,
    error: "Couldn't attach the file",
  });

  const toggle = async (a: Assignment) => {
    setBusyId(a.id);
    await setStatus.mutate({ a, status: isDone(a) ? 'In progress' : 'Completed' });
    setBusyId(null);
  };
  const onDelete = async (a: Assignment) => {
    const ok = await confirm({ title: `Delete “${a.title}”?`, message: 'The assignment is removed from your list. You can undo right after.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    setBusyId(a.id);
    await remove.mutate(a);
    setBusyId(null);
  };
  const onFile = async (file: File | undefined) => {
    const a = attachFor.current;
    if (fileRef.current) fileRef.current.value = '';
    attachFor.current = null;
    if (!file || !a) return;
    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : '';
    if (!ATTACH_EXT.includes(ext)) {
      toast(`Couldn't attach the file: ${ext || 'that file type'} isn't supported. Use ${ATTACH_EXT.join(', ')}.`, 'error');
      return;
    }
    setBusyId(a.id);
    await attach.mutate({ a, file });
    setBusyId(null);
  };

  // Exports load their libraries on click, so /assignments does not ship jspdf.
  const exportICal = async (all: Assignment[]) => {
    try {
      const { exportAssignmentsToICal } = await import('../utils/icalExport');
      exportAssignmentsToICal(all.map((a) => ({ id: a.id, title: a.title, description: a.description, courseName: courseName(a.course_id), due_date: a.due_date, status: a.status })));
      toast(`Exported ${plural(all.filter((a) => !isDone(a)).length, 'open deadline')} to a calendar file`, 'success');
    } catch (e) {
      toast(`Couldn't export the calendar file: ${errorText(e)}`, 'error');
    }
  };
  const exportPdf = async (all: Assignment[]) => {
    try {
      const { exportAssignmentsToPDF } = await import('../utils/pdfExport');
      await exportAssignmentsToPDF(all.map((a) => ({ title: a.title, courseName: courseName(a.course_id), due_date: a.due_date, status: a.status })));
      toast(`Exported ${plural(all.length, 'assignment')} to PDF`, 'success');
    } catch (e) {
      toast(`Couldn't export the PDF: ${errorText(e)}`, 'error');
    }
  };

  const all = list.data ?? [];
  const noData = all.length === 0;
  const openCreate = () => setDialog({ open: true, editing: null });

  usePageActions(
    <>
      <Menu
        label="Export assignments"
        placement="bottom-end"
        trigger={(t) => <Button {...t} disabled={noData} title={noData ? 'Nothing to export yet' : undefined}>Export</Button>}
        items={[
          { id: 'ical', label: 'Calendar file (.ics)', icon: <Calendar size={16} />, onSelect: () => void exportICal(all) },
          { id: 'pdf', label: 'PDF list', onSelect: () => void exportPdf(all) },
        ]}
      />
      <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate}>New assignment</Button>
    </>,
  );

  const columns: Column<Assignment>[] = [
    {
      id: 'title',
      header: 'Assignment',
      cell: (a) => (
        <div className="acad-title-cell">
          <div className="acad-title-row">
            <span className={`acad-title${isDone(a) ? ' is-done' : ''}`}>{a.title}</span>
            <Badge variant="outline" icon={false}>{a.type ?? 'Other'}</Badge>
          </div>
          {a.description && <span className="acad-sub">{a.description.length > 90 ? `${a.description.slice(0, 90)}…` : a.description}</span>}
        </div>
      ),
    },
    { id: 'course', header: 'Course', width: '16%', cell: (a) => <span className="acad-muted">{courseName(a.course_id)}</span> },
    {
      id: 'due',
      header: 'Due',
      width: '270px',
      cell: (a) => {
        const u = urgency(a.due_date);
        return (
          <div className="acad-due">
            <span className="acad-due-date">{formatDay(a.due_date)}</span>
            {!isDone(a) && <Badge tone={u.tone}>{u.label}</Badge>}
          </div>
        );
      },
    },
    { id: 'status', header: 'Status', width: '130px', cell: (a) => <Badge tone={statusTone(a.status)}>{a.status}</Badge> },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '210px',
      cell: (a) => (
        <div className="acad-actions">
          {a.file_url && (
            <a className="acad-link" href={a.file_url} target="_blank" rel="noreferrer" aria-label={`Open the file attached to ${a.title}`}>File</a>
          )}
          <Button size="sm" variant={isDone(a) ? 'ghost' : 'secondary'} disabled={busyId === a.id} aria-label={`${isDone(a) ? 'Reopen' : 'Complete'} ${a.title}`} onClick={() => void toggle(a)}>
            {isDone(a) ? 'Reopen' : 'Complete'}
          </Button>
          <Menu
            label={`More actions for ${a.title}`}
            placement="bottom-end"
            trigger={(t) => <IconButton {...t} size="sm" aria-label={`More actions for ${a.title}`} disabled={busyId === a.id}><Ellipsis size={16} /></IconButton>}
            items={[
              { id: 'edit', label: 'Edit', onSelect: () => setDialog({ open: true, editing: a }) },
              { id: 'attach', label: a.file_url ? 'Replace file' : 'Attach file', onSelect: () => { attachFor.current = a; fileRef.current?.click(); } },
              { id: 'delete', label: 'Delete', danger: true, onSelect: () => void onDelete(a) },
            ]}
          />
        </div>
      ),
    },
  ];

  const groupsFor = (rows: Assignment[]): { title: string; rows: Assignment[] }[] => {
    if (view === 'completed') return rows.length ? [{ title: 'Completed', rows: [...rows].sort((a, b) => byDue(b, a)) }] : [];
    const sorted = [...rows].sort(byDue);
    const bucket = (keyOf: (a: Assignment) => string, order?: string[]) => {
      const map = new Map<string, Assignment[]>();
      for (const a of sorted) map.set(keyOf(a), [...(map.get(keyOf(a)) ?? []), a]);
      const keys = order ? order.filter((k) => map.has(k)) : [...map.keys()].sort((x, y) => x.localeCompare(y));
      return keys.map((k) => ({ title: k, rows: map.get(k) ?? [] }));
    };
    if (view === 'course') return bucket((a) => courseName(a.course_id));
    if (view === 'type') return bucket((a) => a.type ?? 'Other', ['Homework', 'Quiz', 'Project', 'Test', 'Other']);
    return bucket((a) => (daysUntil(a.due_date) < 0 ? 'Overdue' : daysUntil(a.due_date) <= 7 ? 'Due in the next 7 days' : 'Later'), ['Overdue', 'Due in the next 7 days', 'Later']);
  };

  return (
    <div className="acad">
      <PageState
        request={list}
        what="assignments"
        skeleton={<div className="acad-groups"><Skeleton height="2rem" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>}
        empty={{
          title: 'No assignments yet',
          description: 'Add what is due and Cortex groups it by urgency.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate}>New assignment</Button>,
        }}
      >
        {(data) => {
          const needle = q.trim().toLowerCase();
          const scoped = data.filter((a) => (!courseFilter || String(a.course_id) === courseFilter) && (!needle || a.title.toLowerCase().includes(needle)));
          const shown = scoped.filter((a) => (view === 'completed' ? isDone(a) : view === 'current' ? !isDone(a) : true));
          const open = data.filter((a) => !isDone(a));
          const overdue = open.filter((a) => daysUntil(a.due_date) < 0).length;
          const soon = open.filter((a) => daysUntil(a.due_date) >= 0 && daysUntil(a.due_date) <= 7).length;
          const activeCount = (courseFilter ? 1 : 0) + (q ? 1 : 0);
          const groups = groupsFor(shown);
          return (
            <>
              <p className="acad-summary" role="status">
                <span className="acad-summary-item"><strong>{open.length}</strong> open</span>
                <span className="acad-summary-item"><strong>{overdue}</strong> overdue</span>
                <span className="acad-summary-item"><strong>{soon}</strong> due in 7 days</span>
                <span className="acad-summary-item"><strong>{data.length - open.length}</strong> completed</span>
              </p>
              <Tabs items={VIEWS} value={view} onChange={(id) => setParam('list', id === 'current' ? '' : id)} label="Assignment views">
                <TabPanel id={view}>
                  <FilterBar
                    label="Filter assignments"
                    search={<SearchInput aria-label="Search assignments by title" placeholder="Search by title" value={q} onValueChange={(v) => setParam('q', v)} />}
                    activeCount={activeCount}
                    onClear={clearFilters}
                  >
                    <Select aria-label="Filter by course" value={courseFilter} onChange={(e) => setParam('course', e.target.value)}>
                      <option value="">All courses</option>
                      {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                    </Select>
                  </FilterBar>
                  {groups.length === 0 ? (
                    <EmptyState
                      compact
                      title={activeCount ? 'No assignments match these filters' : view === 'completed' ? 'Nothing completed yet' : 'Nothing open right now'}
                      description={activeCount ? undefined : view === 'completed' ? 'Completed assignments show up here.' : 'You are all caught up.'}
                      action={activeCount ? <Button onClick={clearFilters}>Clear filters</Button> : undefined}
                    />
                  ) : (
                    <div className="acad-groups">
                      {groups.map((g) => (
                        <section key={g.title} className="acad-group" aria-label={g.title}>
                          {view !== 'completed' && <SectionHeader title={g.title} description={plural(g.rows.length, 'assignment')} />}
                          <Table caption={`${g.title} assignments`} columns={columns} rows={g.rows} rowKey={(a) => a.id} density="comfortable" />
                        </section>
                      ))}
                    </div>
                  )}
                </TabPanel>
              </Tabs>
            </>
          );
        }}
      </PageState>
      <input ref={fileRef} type="file" className="acad-hidden-input" accept={ATTACH_EXT.join(',')} aria-label="Attach a file to the assignment" tabIndex={-1} onChange={(e) => void onFile(e.target.files?.[0])} />
      <AssignmentDialog
        open={dialog.open}
        editing={dialog.editing}
        courses={courses}
        coursesFailed={coursesReq.status === 'error'}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
      />
    </div>
  );
};
