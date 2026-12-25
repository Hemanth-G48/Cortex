import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { endpoints, dailyScheduleApi } from '../services/api';
import type { Assignment, DailyScheduleItem, Exam, Task } from '../services/api';
import { useProfile } from '../hooks/useProfile';
import { SkeletonCard } from '../components/shared/Skeleton';
import { BrainDumpWidget } from '../components/BrainDumpWidget';
import { RemindersList } from '../components/taskmanager/RemindersList';
import { EnrollmentBadge } from '../components/dashboard/EnrollmentBadge';
import { TodayCaptures } from '../components/kb/TodayCaptures';
import { NextUpCard } from '../components/kb/NextUpCard';

/**
 * Dashboard v2 (dashboard-audit rework): one coherent, decision-oriented page.
 *
 * Composition (top → bottom):
 *  1. Welcome card — greeting, date, counts that matter, primary action + links.
 *  2. Today's priorities — overdue / due-today tasks with inline complete.
 *  3. Today's schedule — today's planned blocks (time + activity + done).
 *  4. Deadlines + Brain Dump.
 *  5. Optional: captured today, next study action, enrollment, reminders.
 *
 * Removed from the previous dashboard (see docs/DASHBOARD_AUDIT_REPORT.md):
 * the five stat tiles, the full course grid, the Recent Tasks table (third
 * copy of tasks), the KB radar chart, the week calendar (all-empty), the
 * AI Insights wall of text, the "My Curriculum" duplicate of the enrollment
 * card, and the empty TodayCaptures wrapper. Detailed management lives on
 * the dedicated pages each section links to.
 */

/** Local (not UTC) ISO date — IST evenings must not roll over to tomorrow. */
const localIso = (d: Date = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Compact due-date label + urgency tone for a date string. */
const dueInfo = (iso: string, todayIso: string): { label: string; tone: 'danger' | 'warn' | 'muted' } => {
  const t = new Date(`${todayIso}T00:00:00`);
  const d = new Date(`${iso}T00:00:00`);
  const days = Math.round((d.getTime() - t.getTime()) / 86400000);
  if (days < 0) return { label: days === -1 ? '1 day overdue' : `${-days} days overdue`, tone: 'danger' };
  if (days === 0) return { label: 'due today', tone: 'warn' };
  if (days === 1) return { label: 'due tomorrow', tone: 'warn' };
  if (days <= 7) return { label: `due in ${days} days`, tone: 'warn' };
  const [, m, day] = iso.split('-');
  return { label: `due ${Number(day)} ${MONTHS[Number(m) - 1]}`, tone: 'muted' };
};

const PRIORITY_RANK: Record<string, number> = { High: 0, Medium: 1, Low: 2 };

const chipStyle: Record<string, React.CSSProperties> = {
  danger: { background: 'var(--danger-muted, rgba(255,77,106,0.12))', color: 'var(--danger)' },
  warn: { background: 'var(--warning-muted, rgba(255,214,160,0.12))', color: 'var(--warning)' },
  muted: { background: 'var(--bg-hover)', color: 'var(--text-secondary)' },
};

export const Dashboard = () => {
  const { profile } = useProfile();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [schedule, setSchedule] = useState<DailyScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const todayIso = localIso();

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      endpoints.tasks.list(),
      endpoints.assignments.list(),
      endpoints.exams.list(),
      dailyScheduleApi.list(localIso()).catch(() => [] as DailyScheduleItem[]),
    ])
      .then(([t, a, e, s]) => {
        setTasks(t);
        setAssignments(a);
        setExams(e);
        setSchedule(s);
      })
      .catch(() => setError('Could not load dashboard data — is the backend running?'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  // ---- derived, all from live records -------------------------------------
  const openTasks = tasks.filter((t) => t.status !== 'Completed');
  const dueTodayTasks = openTasks.filter((t) => t.due_date === todayIso);
  const overdueTasks = openTasks.filter((t) => t.due_date != null && t.due_date < todayIso);
  const priorities = [
    ...dueTodayTasks.slice().sort((a, b) => (PRIORITY_RANK[a.priority_tag ?? ''] ?? 3) - (PRIORITY_RANK[b.priority_tag ?? ''] ?? 3)),
    ...overdueTasks
      .slice()
      .sort((a, b) =>
        ((PRIORITY_RANK[a.priority_tag ?? ''] ?? 3) - (PRIORITY_RANK[b.priority_tag ?? ''] ?? 3)) ||
        (b.due_date ?? '').localeCompare(a.due_date ?? '')),
  ].slice(0, 6);

  const pastDueAssignments = assignments.filter((a) => a.status !== 'Completed' && a.due_date != null && a.due_date < todayIso);
  const upcomingDeadlines = [
    ...assignments
      .filter((a) => a.status !== 'Completed' && a.due_date != null && a.due_date >= todayIso)
      .map((a) => ({ key: `a-${a.id}`, kind: 'assignment' as const, title: a.title, date: a.due_date })),
    ...exams
      .filter((e) => e.status !== 'Completed' && e.date != null && e.date >= todayIso)
      .map((e) => ({ key: `e-${e.id}`, kind: 'exam' as const, title: e.title, date: e.date })),
  ].sort((x, y) => x.date.localeCompare(y.date)).slice(0, 6);

  const scheduleDone = schedule.filter((s) => s.done).length;
  const nowHM = `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`;
  const nextBlockId = schedule.find((s) => !s.done && s.time_range.slice(0, 5) > nowHM)?.id ?? null;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const dateLabel = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  const completeTask = (t: Task) => {
    endpoints.tasks
      .update(t.id, { status: 'Completed' })
      .then(() => load())
      .catch(() => setError('Could not complete the task — is the backend running?'));
  };

  return (
    <div className="dash-page">
      <Header title="Dashboard" />
      {error && (
        <div className="card" style={{ marginBottom: '1rem', borderColor: 'var(--danger)' }}>
          <div style={{ color: 'var(--danger)', marginBottom: '0.5rem' }}>⚠ {error}</div>
          <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
        </div>
      )}

      {/* ── 1. Welcome / daily overview ─────────────────────────────────── */}
      <div className="card" style={{ padding: '1rem 1.25rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '1.05rem', fontWeight: 700 }}>
            {greeting}, {profile?.name ?? 'there'} 👋
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>{dateLabel}</div>
          {/* DASH-1: counts and "All clear" are shown only for a successful load. */}
          {!loading && !error && (
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.55rem' }}>
              {overdueTasks.length > 0 && (
                <span className="dash-chip" style={chipStyle.danger}>⏰ {overdueTasks.length} task{overdueTasks.length === 1 ? '' : 's'} overdue</span>
              )}
              {dueTodayTasks.length > 0 && (
                <span className="dash-chip" style={chipStyle.warn}>📌 {dueTodayTasks.length} due today</span>
              )}
              {pastDueAssignments.length > 0 && (
                <span className="dash-chip" style={chipStyle.muted}>📝 {pastDueAssignments.length} assignments past due</span>
              )}
              {upcomingDeadlines.length > 0 && (
                <span className="dash-chip" style={chipStyle.warn}>📅 {upcomingDeadlines.length} upcoming deadline{upcomingDeadlines.length === 1 ? '' : 's'}</span>
              )}
              {overdueTasks.length === 0 && dueTodayTasks.length === 0 && pastDueAssignments.length === 0 && upcomingDeadlines.length === 0 && (
                <span className="dash-chip" style={chipStyle.muted}>All clear — nothing overdue or due 🎉</span>
              )}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <Link className="btn btn-primary btn-sm" to="/today">Open today's plan →</Link>
          <Link className="btn btn-ghost btn-sm" to="/tasks">Tasks</Link>
          <Link className="btn btn-ghost btn-sm" to="/assignments">Assignments</Link>
          <Link className="btn btn-ghost btn-sm" to="/vault-search">Vault search</Link>
        </div>
      </div>

      {loading ? (
        <div className="dashboard-grid-2col">
          <SkeletonCard /><SkeletonCard /><SkeletonCard /><SkeletonCard />
        </div>
      ) : error ? null : (
        <>
          {/* ── 2 + 3. Priorities and today's schedule ──────────────────── */}
          <div className="dashboard-grid-2col">
            <section className="page-section">
              <div className="dash-sec-head">
                <h2>Today's priorities</h2>
                <Link className="btn btn-ghost btn-sm" to="/tasks">{openTasks.length} open → manage</Link>
              </div>
              <div className="card">
                {priorities.length === 0 ? (
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0 }}>
                    Nothing overdue or due today. Add something from Tasks or the ＋ button.
                  </p>
                ) : (
                  priorities.map((t) => {
                    const due = t.due_date ? dueInfo(t.due_date, todayIso) : null;
                    return (
                      <div className="dash-row" key={t.id}>
                        <input
                          type="checkbox"
                          aria-label={`Complete ${t.title}`}
                          onChange={() => completeTask(t)}
                          className="todo-checkbox"
                        />
                        <Link className="dash-row-title" to="/tasks" title="Open in Tasks">{t.title}</Link>
                        {t.priority_tag && (
                          <span className={`priority-${t.priority_tag.toLowerCase()}`} style={{ fontSize: '0.62rem', fontWeight: 700 }}>
                            {t.priority_tag}
                          </span>
                        )}
                        {due && <span className="dash-chip" style={chipStyle[due.tone]}>{due.label}</span>}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            <section className="page-section">
              <div className="dash-sec-head">
                <h2>Today's schedule</h2>
                <Link className="btn btn-ghost btn-sm" to="/today">Open day planner →</Link>
              </div>
              <div className="card">
                {schedule.length === 0 ? (
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0 }}>
                    No blocks planned today — plan the day in the day planner.
                  </p>
                ) : (
                  <>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                      {scheduleDone} / {schedule.length} done
                    </div>
                    {schedule.map((s) => (
                      <div className="dash-row" key={s.id}>
                        <span className="dash-chip" style={chipStyle.muted}>{s.time_range}</span>
                        <span
                          className="dash-row-title"
                          style={{ textDecoration: s.done ? 'line-through' : 'none', opacity: s.done ? 0.6 : 1, cursor: 'default' }}
                        >
                          {s.activity}
                        </span>
                        {s.id === nextBlockId && <span className="dash-chip" style={chipStyle.warn}>next</span>}
                        {s.category && <span className="dash-chip" style={chipStyle.muted}>{s.category}</span>}
                      </div>
                    ))}
                  </>
                )}
              </div>
            </section>
          </div>

          {/* ── 4. Deadlines + capture ──────────────────────────────────── */}
          <div className="dashboard-grid-2col">
            <section className="page-section">
              <div className="dash-sec-head">
                <h2>Deadlines</h2>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <Link className="btn btn-ghost btn-sm" to="/assignments">Assignments</Link>
                  <Link className="btn btn-ghost btn-sm" to="/exams">Exams</Link>
                </div>
              </div>
              <div className="card">
                {upcomingDeadlines.length === 0 && pastDueAssignments.length === 0 ? (
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0 }}>No upcoming deadlines.</p>
                ) : (
                  <>
                    {upcomingDeadlines.length === 0 && (
                      <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.4rem' }}>
                        No upcoming deadlines.
                      </p>
                    )}
                    {upcomingDeadlines.map((d) => {
                      const due = dueInfo(d.date, todayIso);
                      return (
                        <div className="dash-row" key={d.key}>
                          <span>{d.kind === 'exam' ? '📋' : '📝'}</span>
                          <Link className="dash-row-title" to={d.kind === 'exam' ? '/exams' : '/assignments'} title="Open">
                            {d.title}
                          </Link>
                          <span className="dash-chip" style={chipStyle[due.tone]}>{due.label}</span>
                        </div>
                      );
                    })}
                    {pastDueAssignments.length > 0 && (
                      <div className="dash-row">
                        <span>⚠</span>
                        <Link className="dash-row-title" to="/assignments">
                          {pastDueAssignments.length} assignment{pastDueAssignments.length === 1 ? '' : 's'} still open past due
                        </Link>
                        <span className="dash-chip" style={chipStyle.danger}>review</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            <section className="page-section">
              <div className="dash-sec-head">
                <h2>Brain dump</h2>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>autosaves to your vault</span>
              </div>
              <BrainDumpWidget />
            </section>
          </div>

          {/* ── 5. Optional context: captures, next action, enrollment, reminders ── */}
          <TodayCaptures />
          <div style={{ maxWidth: 640 }}>
            <NextUpCard hideWhenEmpty />
          </div>

          <div className="dashboard-grid-2col">
            <div className="page-section">
              <EnrollmentBadge />
            </div>
            <section className="page-section">
              <div className="dash-sec-head">
                <h2>Reminders</h2>
              </div>
              <div className="card">
                <RemindersList />
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
};
