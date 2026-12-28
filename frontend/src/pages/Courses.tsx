import { useState } from 'react';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Button, Skeleton, useConfirm, useToast } from '../design/ui';
import { CircleAlert, CircleCheck, Info, Plus, RefreshCw } from '../design/icons';
import { CourseCardsGrid } from '../components/courses/CourseCardsGrid';
import { CourseDialog } from '../components/courses/CourseDialog';
import { formatTime, plural, sourceOf } from '../components/courses/courseSource';
import { AcademicResourcesGrid } from '../components/resources/AcademicResourcesGrid';
import { endpoints } from '../services/api';
import type { Course } from '../services/api';
import '../components/courses/courses.css';

type Result = { kind: 'success' | 'info' | 'error'; text: string };

const RESULT_ICON = { success: CircleCheck, info: Info, error: CircleAlert } as const;

// Active subjects first (In progress / Not started), then completed, then title.
const rank = (c: Course) => (c.status === 'Completed' ? 1 : 0);
const byStatusThenTitle = (a: Course, b: Course) => rank(a) - rank(b) || a.title.localeCompare(b.title);

/** Courses tab (header-less: the hub's Page owns the h1). */
export const Courses = () => {
  const { toast } = useToast();
  const confirm = useConfirm();
  const list = useRequest<Course[]>(['courses'], () => endpoints.courses.list());
  const status = useRequest(['courses', 'sync-status'], () => endpoints.courses.syncStatus());
  const [result, setResult] = useState<Result | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Course | null>(null);

  const syncKb = useMutation(() => endpoints.courses.syncKb(), { invalidate: [['courses']], error: "Couldn't sync from Second Brain" });
  const syncClassroom = useMutation(() => endpoints.classroom.courses(), { invalidate: [['courses']], error: "Couldn't sync Google Classroom" });
  const syncing = syncKb.isPending || syncClassroom.isPending;

  const removeCourse = useMutation((c: Course) => endpoints.courses.delete(c.id), {
    invalidate: [['courses'], ['grades']],
    success: (_r, c) => `Deleted “${c.title}”`,
    error: "Couldn't delete the course",
    // The server has no restore: Undo records the course again from what the card knew.
    undo: (_r, c) => endpoints.courses.create({ title: c.title, description: c.description ?? null, status: c.status, color: c.color ?? null }),
  });
  const askDelete = async (c: Course) => {
    const ok = await confirm({
      title: `Delete “${c.title}”?`,
      message: 'The course and its grades are removed. You can undo right after.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await removeCourse.mutate(c);
  };

  const announce = (r: Result) => {
    setResult(r);
    toast(r.text, r.kind === 'info' ? 'info' : 'success');
  };

  const runKb = async () => {
    setResult(null);
    const res = await syncKb.mutate();
    if (!res.ok) { setResult({ kind: 'error', text: res.error.userMessage }); return; }
    const s = res.data;
    const extra = s.course_tags === 0 && s.course_folders === 0 ? ' No subjects found yet: tag a note with `course:<name>` or keep notes in top-level vault folders.' : '';
    announce({ kind: 'success', text: `Second Brain synced: ${s.created} created, ${s.updated} updated, ${s.removed} removed${s.course_folders > 0 ? ` (${s.course_folders} from folders)` : ''}.${extra}` });
  };

  const runClassroom = async () => {
    setResult(null);
    const res = await syncClassroom.mutate();
    if (!res.ok) { setResult({ kind: 'error', text: res.error.userMessage }); return; }
    // The mock source never persists courses, so it must not read as an import.
    if (res.data.source === 'mock') announce({ kind: 'info', text: 'Google Classroom is not connected (offline demo): nothing was imported. Connect Google to sync live courses.' });
    else announce({ kind: 'success', text: `Google Classroom synced: ${plural(res.data.courses.length, 'course')} imported.` });
  };

  usePageActions(
    <>
      <Button leadingIcon={<RefreshCw size={16} />} onClick={() => void runKb()} loading={syncKb.isPending} disabled={syncing && !syncKb.isPending}>
        {syncKb.isPending ? 'Syncing…' : 'Sync from Second Brain'}
      </Button>
      <Button leadingIcon={<RefreshCw size={16} />} onClick={() => void runClassroom()} loading={syncClassroom.isPending} disabled={syncing && !syncClassroom.isPending}>
        {syncClassroom.isPending ? 'Syncing…' : 'Sync Google Classroom'}
      </Button>
      <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setCreating(true)}>New course</Button>
    </>,
  );

  const s = status.data;
  const googleLabel = s?.google.connected ? 'Google connected' : s?.google.configured ? 'Google not connected' : 'Google not configured';
  const ResultIcon = result ? RESULT_ICON[result.kind] : null;

  return (
    <div className="crs">
      {s && (
        <p className="crs-meta" data-testid="sync-status">
          <span title="Second Brain sources (folders)">{plural(s.sources, 'source')}</span>
          <span title="Second Brain documents">{plural(s.documents, 'document')}</span>
          <span title="Notes tagged course:<name>">{plural(s.course_tags, 'course tag')}</span>
          <span title="Subjects derived from top-level vault folders">{plural(s.course_folders ?? 0, 'folder subject')}</span>
          <span title="Last automatic or manual Second Brain sync">last sync {formatTime(s.last_sync?.synced_at)}</span>
          <span title="Google Classroom connection">{googleLabel}</span>
        </p>
      )}
      {status.status === 'error' && (
        <p className="crs-hint">
          Couldn't load the sync status. <button type="button" className="app-link-button" onClick={status.reload}>Retry</button>
        </p>
      )}
      {result && ResultIcon && (
        <p className={`crs-result is-${result.kind}`}>
          <ResultIcon size={16} aria-hidden="true" />
          <span>{result.text}</span>
        </p>
      )}

      <PageState
        request={list}
        what="courses"
        skeleton={<div className="crs-grid"><Skeleton height="7.5rem" /><Skeleton height="7.5rem" /><Skeleton height="7.5rem" /></div>}
        empty={{
          title: 'No courses yet',
          description: (
            <>
              Courses come from your Second Brain (tag a note <code>course:&lt;name&gt;</code> or keep notes in a top-level vault folder), from Google Classroom, or by hand.
            </>
          ),
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setCreating(true)}>New course</Button>,
        }}
      >
        {(courses) => {
          const active = courses.filter((c) => c.status !== 'Completed').length;
          const groups = {
            sb: courses.filter((c) => sourceOf(c) === 'second-brain').sort(byStatusThenTitle),
            gc: courses.filter((c) => sourceOf(c) === 'classroom').sort(byStatusThenTitle),
            manual: courses.filter((c) => sourceOf(c) === 'manual').sort(byStatusThenTitle),
          };
          return (
            <>
              <p className="crs-summary" role="status">
                <span className="crs-summary-item"><strong>{courses.length}</strong> total</span>
                <span className="crs-summary-item"><strong>{active}</strong> active</span>
                <span className="crs-summary-item"><strong>{courses.length - active}</strong> completed</span>
              </p>
              <CourseCardsGrid
                courses={groups.sb}
                title="Second Brain"
                emptyHint={'No subjects derived from Second Brain yet. Tag a note with course:<name> (for example course:Operating Systems) or keep notes in a top-level vault folder, then sync from Second Brain.'}
                onEdit={setEditing}
                onDelete={(c) => void askDelete(c)}
              />
              <CourseCardsGrid courses={groups.gc} title="Google Classroom" emptyHint="No Classroom courses linked yet. Connect Google Classroom and sync to import your enrolled courses." onEdit={setEditing} onDelete={(c) => void askDelete(c)} />
              <CourseCardsGrid courses={groups.manual} title="Manual" emptyHint="No courses added by hand. Use New course to add one." onEdit={setEditing} onDelete={(c) => void askDelete(c)} />
            </>
          );
        }}
      </PageState>

      <AcademicResourcesGrid />
      <CourseDialog open={creating} onClose={() => setCreating(false)} />
      <CourseDialog open={!!editing} course={editing} onClose={() => setEditing(null)} />
    </div>
  );
};
