import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Skeleton, Table, useConfirm, type Column } from '../design/ui';
import { Plus } from '../design/icons';
import { EventDialog } from '../components/timetable/EventDialog';
import { TimetableGrid } from '../components/timetable/TimetableGrid';
import { dayName, hhmm, overlapIds, toMinutes } from '../components/timetable/timetable';
import { plural } from '../components/courses/courseSource';
import { endpoints } from '../services/api';
import type { Course, ScheduleEvent } from '../services/api';
import '../components/courses/courses.css';

/** Timetable tab (header-less: the hub's Page owns the h1). */
export const Schedule = () => {
  const [params] = useSearchParams();
  const dayParam = params.get('day_of_week');
  const day = dayParam !== null && dayParam !== '' && Number.isInteger(Number(dayParam)) ? Number(dayParam) : undefined;
  const confirm = useConfirm();

  const list = useRequest<ScheduleEvent[]>(['schedule', day ?? 'all'], () => endpoints.schedule.list(day));
  const coursesReq = useRequest<Course[]>(['courses'], () => endpoints.courses.list());
  const courses = useMemo(() => coursesReq.data ?? [], [coursesReq.data]);
  const [dialog, setDialog] = useState<{ open: boolean; editing: ScheduleEvent | null }>({ open: false, editing: null });
  const [busyId, setBusyId] = useState<number | null>(null);

  const entries = useMemo(() => list.data ?? [], [list.data]);

  // An event belongs to a course by its link, or by an exact title / vault folder name (defect #59).
  const courseOf = useMemo(() => {
    const byId = new Map(courses.map((c) => [c.id, c]));
    const byTitle = new Map<string, Course>();
    for (const c of courses) {
      byTitle.set(c.title.trim().toLowerCase(), c);
      const folder = c.kb_folder_path?.split(/[\\/]/).filter(Boolean).pop();
      if (folder) byTitle.set(folder.trim().toLowerCase(), c);
    }
    return (e: ScheduleEvent) => (e.reference_type === 'course' && e.reference_id != null ? byId.get(e.reference_id) : undefined) ?? byTitle.get(e.title.trim().toLowerCase());
  }, [courses]);

  // Only courses that own a block and have no colour of their own need the vault lookup (one call each, one request key).
  const needColour = useMemo(() => [...new Set(entries.map(courseOf).filter((c): c is Course => !!c && !c.color && !!c.kb_folder_path).map((c) => c.id))].sort((a, b) => a - b), [entries, courseOf]);
  const domainColours = useRequest<Record<number, string>>(
    ['schedule', 'course-colours', needColour],
    async () => {
      const rows = await Promise.all(needColour.map((id) => endpoints.courses.content(id).then((c) => [id, c.second_brain?.domains?.find((d) => d.color)?.color ?? null] as const).catch(() => [id, null] as const)));
      return Object.fromEntries(rows.filter((r): r is readonly [number, string] => r[1] !== null));
    },
    { enabled: needColour.length > 0, retry: false },
  );

  const coloured = useMemo(
    () => entries.map((e) => {
      const c = courseOf(e);
      const colour = c ? c.color ?? domainColours.data?.[c.id] : undefined;
      return colour && !e.color ? { ...e, color: colour } : e;
    }),
    [entries, courseOf, domainColours.data],
  );
  const overlaps = useMemo(() => overlapIds(entries), [entries]);

  const remove = useMutation((e: ScheduleEvent) => endpoints.schedule.delete(e.id), {
    invalidate: [['schedule']],
    success: (_r, e) => `Deleted “${e.title}”`,
    error: "Couldn't delete the event",
    // The server has no restore: Undo creates the same event again (new id).
    undo: (_r, e) => endpoints.schedule.create({ title: e.title, day_of_week: e.day_of_week, start_time: e.start_time, end_time: e.end_time, event_type: e.event_type, location: e.location, reference_type: e.reference_type, reference_id: e.reference_id, color: e.color }),
  });
  const onDelete = async (e: ScheduleEvent) => {
    const ok = await confirm({ title: `Delete “${e.title}”?`, message: 'The event is removed from every week. You can undo right after.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    setBusyId(e.id);
    await remove.mutate(e);
    setBusyId(null);
  };

  const openCreate = () => setDialog({ open: true, editing: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate}>New event</Button>);

  const columns: Column<ScheduleEvent>[] = [
    {
      id: 'title',
      header: 'Event',
      cell: (e) => (
        <div className="crs-cell">
          <span className="crs-cell-title">{e.title}</span>
          {courseOf(e) && <span className="crs-cell-sub">{courseOf(e)?.title}</span>}
        </div>
      ),
    },
    { id: 'day', header: 'Day', width: '9rem', cell: (e) => dayName(e.day_of_week) },
    {
      id: 'time',
      header: 'Time',
      width: '11rem',
      cell: (e) => (
        <div className="crs-time">
          <span>{e.start_time ? `${hhmm(e.start_time)}–${hhmm(e.end_time) ?? '?'}` : 'No time set'}</span>
          {overlaps.has(e.id) && <Badge tone="warning">Overlaps</Badge>}
        </div>
      ),
    },
    { id: 'where', header: 'Type and place', cell: (e) => <span className="crs-muted">{[e.event_type, e.location].filter(Boolean).join(' · ') || '—'}</span> },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '10rem',
      cell: (e) => (
        <div className="crs-actions">
          <Button size="sm" variant="ghost" aria-label={`Edit ${e.title}`} disabled={busyId === e.id} onClick={() => setDialog({ open: true, editing: e })}>Edit</Button>
          <Button size="sm" variant="ghost" aria-label={`Delete ${e.title}`} disabled={busyId === e.id} onClick={() => void onDelete(e)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="crs">
      <PageState
        request={list}
        what="the timetable"
        skeleton={<Skeleton height="22rem" />}
        empty={{
          title: day !== undefined ? `Nothing on ${dayName(day)}` : 'No events scheduled',
          description: day !== undefined ? 'Open the full timetable to see the other days.' : 'Add your classes and weekly commitments to build a timetable.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openCreate}>New event</Button>,
        }}
      >
        {(rows) => {
          const untimed = rows.filter((e) => toMinutes(e.start_time) === null).length;
          return (
            <>
              <p className="crs-summary" role="status">
                <span className="crs-summary-item"><strong>{rows.length}</strong> {rows.length === 1 ? 'event' : 'events'}{day !== undefined ? ` on ${dayName(day)}` : ' a week'}</span>
                {overlaps.size > 0 && <span className="crs-summary-item"><strong>{overlaps.size}</strong> overlapping</span>}
                {untimed > 0 && <span className="crs-summary-item">{plural(untimed, 'event')} without a time (listed below)</span>}
              </p>
              <TimetableGrid entries={coloured} onOpen={(e) => setDialog({ open: true, editing: e })} />
              <Table caption="Weekly events" columns={columns} rows={rows} rowKey={(e) => e.id} density="comfortable" />
            </>
          );
        }}
      </PageState>
      <EventDialog open={dialog.open} editing={dialog.editing} courses={courses} onClose={() => setDialog((d) => ({ ...d, open: false }))} />
    </div>
  );
};
