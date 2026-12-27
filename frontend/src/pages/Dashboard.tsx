import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import { useProfile } from '../hooks/useProfile';
import { useDashboardData, type Source } from '../hooks/useDashboardData';
import { DASH_SECTION_IDS, useDashboardLayout, type DashSectionId } from '../hooks/useDashboardLayout';
import { localIso } from '../utils/localDate';
import { BrainDumpWidget } from '../components/BrainDumpWidget';
import { RemindersList } from '../components/taskmanager/RemindersList';
import { EnrollmentBadge } from '../components/dashboard/EnrollmentBadge';
import { TodayCaptures } from '../components/kb/TodayCaptures';
import { DashSection, type DashItem } from '../components/dashboard/DashSection';
import { NextBestAction } from '../components/dashboard/NextBestAction';
import { ExamReadinessCard } from '../components/dashboard/ExamReadinessCard';
import { DailyLoopSections } from '../components/today/DailyLoopSections';
import { useExamReadiness } from '../hooks/useExamReadiness';
import { byPriorityThenDue, dueInfo, pickNextAction, recommendationReason, toneStyle } from '../components/dashboard/dashUtils';
import { StateLabel } from '../components/mastery/StateLabel';
import { stateLabel } from '../components/mastery/stateLabels';
import { IntelSummaryCard } from '../components/dashboard/IntelSummaryCard';
import type { Task } from '../services/api';

/**
 * Dashboard (Phase 7 W5): a calm, decision-oriented page.
 *
 *  1. Welcome card: greeting, date, streak and focus time, counts that matter.
 *  2. Next best action: one thing to do now, with the reason it was picked.
 *  3. Four overviews (today's plan, learning, deadlines, habits), at most three
 *     items each with "View all". Each loads on its own: a failed source shows
 *     an error with Retry, never an empty state or "All clear".
 *  4. Brain dump, reminders, captures and enrolment (unchanged widgets).
 *
 * Replaced from the previous version: the full schedule list (now a progress
 * line in "Today's plan" and the Today page), and the separate NextUpCard
 * request (the Today overview already carries the study recommendation).
 */

const loadErr = (what: string) => `Could not load ${what}.`;

const statusOf = (...src: Source<unknown>[]) => ({
  loading: src.some((s) => s.status === 'loading'),
  failed: src.filter((s) => s.status === 'error'),
  allFailed: src.every((s) => s.status === 'error'),
  anyFailed: src.some((s) => s.status === 'error'),
});

const SECTION_TITLES: Record<DashSectionId, string> = {
  today: "Today's plan",
  learning: 'Learning',
  productivity: 'Deadlines',
  life: 'Habits today',
};

const StatPill = ({ children }: { children: ReactNode }) => (
  <span className="dash-chip" style={{ ...toneStyle.muted, fontSize: '0.72rem' }}>{children}</span>
);

export const Dashboard = () => {
  const { profile } = useProfile();
  const data = useDashboardData();
  const { layout, move, setHidden, reset } = useDashboardLayout();
  const readiness = useExamReadiness();
  const { tasks, assignments, exams, today, weekly, summary, habits } = data;
  const [actionError, setActionError] = useState<string | null>(null);

  const now = new Date();
  const todayIso = localIso(now);
  const nowHM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const dateLabel = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  // ---- derived from live records; each block is used only when its source loaded ----
  const openTasks = (tasks.data ?? []).filter((t) => t.status !== 'Completed');
  const dueTodayTasks = openTasks.filter((t) => t.due_date === todayIso);
  const overdueTasks = openTasks.filter((t) => t.due_date != null && t.due_date < todayIso);
  const priorities = [...overdueTasks.sort(byPriorityThenDue), ...dueTodayTasks.sort(byPriorityThenDue)];

  const pastDueAssignments = (assignments.data ?? []).filter((a) => a.status !== 'Completed' && a.due_date != null && a.due_date < todayIso);
  const upcomingDeadlines = [
    ...(assignments.data ?? [])
      .filter((a) => a.status !== 'Completed' && a.due_date != null && a.due_date >= todayIso)
      .map((a) => ({ key: `a-${a.id}`, kind: 'assignment' as const, title: a.title, date: a.due_date })),
    ...(exams.data ?? [])
      .filter((e) => e.status !== 'Completed' && e.date != null && e.date >= todayIso)
      .map((e) => ({ key: `e-${e.id}`, kind: 'exam' as const, title: e.title, date: e.date })),
  ].sort((x, y) => x.date.localeCompare(y.date));

  const schedule = today.data?.morning.schedule ?? [];
  const nextBlock = schedule.find((s) => !s.done && s.time_range.slice(0, 5) >= nowHM);

  const coreLoaded = tasks.status === 'ok' && assignments.status === 'ok' && exams.status === 'ok';
  const coreLoading = [tasks, assignments, exams].some((s) => s.status === 'loading');
  const allClear = coreLoaded
    && overdueTasks.length === 0 && dueTodayTasks.length === 0
    && pastDueAssignments.length === 0 && upcomingDeadlines.length === 0;

  const action = pickNextAction({
    tasks: tasks.data ?? [],
    studyItems: today.data?.morning.next_actions ?? [],
    schedule,
    todayIso,
    nowHM,
  });
  const actionState = statusOf(tasks, today);

  const completeTask = (t: Task) => {
    setActionError(null);
    endpoints.tasks
      .update(t.id, { status: 'Completed' })
      .then(() => tasks.reload())
      .catch(() => setActionError('Could not complete the task. Try again.'));
  };

  // ---- the four sections ------------------------------------------------
  const todayState = statusOf(tasks);
  const todayItems: DashItem[] = priorities.map((t) => {
    const due = dueInfo(t.due_date as string, todayIso);
    return {
      key: `t-${t.id}`,
      title: t.title,
      to: '/tasks',
      chip: { label: t.priority_tag ? `${t.priority_tag} · ${due.label}` : due.label, tone: due.tone },
      leading: (
        <input
          type="checkbox"
          aria-label={`Complete ${t.title}`}
          onChange={() => completeTask(t)}
          className="todo-checkbox"
        />
      ),
    };
  });
  const doneBlocks = schedule.filter((s) => s.done).length;
  const scheduleLine = today.status === 'ok'
    ? schedule.length === 0
      ? 'No blocks planned today.'
      : `${doneBlocks} of ${schedule.length} blocks done${nextBlock ? ` · next ${nextBlock.time_range.slice(0, 5)} ${nextBlock.activity}` : ''}`
    : null;

  const reviewsDue = today.data?.morning.reviews_due ?? [];
  const learningState = statusOf(today, weekly);
  // The weak-topic list has no reasons; the recommendation for the same topic (Today's payload) does.
  const recByTopic = new Map((today.data?.morning.next_actions ?? []).map((r) => [r.topic_id, r]));
  const learningItems: DashItem[] = [
    ...(reviewsDue.length > 0
      ? [{
          key: 'reviews',
          title: `${reviewsDue.length} review${reviewsDue.length === 1 ? '' : 's'} due`,
          to: '/today', // DASH-3: the due-review list lives on Today
          chip: { label: 'revise', tone: 'warn' as const },
        }]
      : []),
    ...(weekly.data?.weak_topics ?? []).map((w) => {
      const rec = recByTopic.get(w.topic_id);
      return {
        key: `w-${w.topic_id}`,
        title: w.topic_name,
        // DASH-3: topic_id is a KB topic id (not a curriculum unit id), so use the topic's practice deep link.
        to: `/practice?topic=${w.topic_id}`,
        chip: { label: stateLabel(w.state ?? w.classification) ?? w.classification ?? 'Not assessed', tone: 'muted' as const },
        detail: rec && <StateLabel state={rec.state} reason={recommendationReason(rec)} />,
      };
    }),
  ];

  const deadlineState = statusOf(assignments, exams);
  const deadlineItems: DashItem[] = [
    ...(pastDueAssignments.length > 0
      ? [{
          key: 'past-due',
          title: `${pastDueAssignments.length} assignment${pastDueAssignments.length === 1 ? '' : 's'} still open past due`,
          to: '/assignments',
          chip: { label: 'review', tone: 'danger' as const },
        }]
      : []),
    ...upcomingDeadlines.map((d) => {
      const due = dueInfo(d.date, todayIso);
      return {
        key: d.key,
        title: d.title,
        to: d.kind === 'exam' ? '/exams' : '/assignments',
        chip: { label: due.label, tone: due.tone },
      };
    }),
  ];

  const goodHabits = (habits.data ?? []).filter((h) => h.habit_type !== 'bad');
  const habitItems: DashItem[] = goodHabits
    .filter((h) => !h.log_today)
    .sort((a, b) => b.current_streak - a.current_streak)
    .map((h) => ({
      key: `h-${h.id}`,
      title: h.name,
      to: '/habits',
      chip: h.current_streak > 0 ? { label: `🔥 ${h.current_streak}`, tone: 'muted' as const } : undefined,
    }));

  const sections: Record<DashSectionId, ReactElement<{ controls?: ReactNode }>> = {
    today: (
      <DashSection
        key="today"
        title="Today's plan"
        viewAll={{ to: '/today', label: 'View all' }}
        items={todayItems}
        emptyText="Nothing overdue or due today."
        loading={todayState.loading}
        error={todayState.anyFailed ? loadErr('your tasks') : null}
        onRetry={tasks.reload}
        summary={actionError ? <span role="alert" style={{ color: 'var(--danger)' }}>{actionError}</span> : scheduleLine}
        notice={today.status === 'error' ? { text: 'Schedule unavailable.', onRetry: today.reload } : null}
      />
    ),
    learning: (
      <DashSection
        key="learning"
        title="Learning"
        viewAll={{ to: '/weekly-review', label: 'View all' }}
        items={learningItems}
        emptyText={learningState.anyFailed ? 'Nothing to show from the data that loaded.' : 'Nothing due for review and no weak topics flagged.'}
        loading={learningState.loading}
        error={learningState.allFailed ? loadErr('reviews and weak topics') : null}
        onRetry={() => learningState.failed.forEach((s) => s.reload())}
        notice={
          learningState.anyFailed && !learningState.allFailed
            ? { text: today.status === 'error' ? 'Due reviews unavailable.' : 'Weak topics unavailable.', onRetry: () => learningState.failed.forEach((s) => s.reload()) }
            : null
        }
      />
    ),
    productivity: (
      <DashSection
        key="productivity"
        title="Deadlines"
        viewAll={{ to: '/assignments', label: 'View all' }}
        items={deadlineItems}
        emptyText={deadlineState.anyFailed ? 'Nothing to show from the data that loaded.' : 'No upcoming deadlines.'}
        loading={deadlineState.loading}
        error={deadlineState.allFailed ? loadErr('deadlines') : null}
        onRetry={() => deadlineState.failed.forEach((s) => s.reload())}
        notice={
          deadlineState.anyFailed && !deadlineState.allFailed
            ? { text: assignments.status === 'error' ? 'Assignments unavailable.' : 'Exams unavailable.', onRetry: () => deadlineState.failed.forEach((s) => s.reload()) }
            : null
        }
      />
    ),
    life: (
      <DashSection
        key="life"
        title="Habits today"
        viewAll={{ to: '/habits', label: 'View all' }}
        items={habitItems}
        emptyText={goodHabits.length === 0 ? 'No habits yet. Add one in Habits.' : 'All habits logged today 🎉'}
        loading={habits.status === 'loading'}
        error={habits.status === 'error' ? loadErr('your habits') : null}
        onRetry={habits.reload}
        summary={goodHabits.length > 0 ? `${goodHabits.length - habitItems.length} of ${goodHabits.length} logged today` : null}
      />
    ),
  };

  // PERS-2: native buttons, so Enter and Space work; no drag, no widget framework.
  const controlsFor = (id: DashSectionId, visibleIndex: number, visibleCount: number) => (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={`Move ${SECTION_TITLES[id]} up`}
        disabled={visibleIndex === 0}
        onClick={() => move(id, 'up')}
      >↑</button>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={`Move ${SECTION_TITLES[id]} down`}
        disabled={visibleIndex === visibleCount - 1}
        onClick={() => move(id, 'down')}
      >↓</button>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={`Hide ${SECTION_TITLES[id]}`}
        onClick={() => setHidden(id, true)}
      >Hide</button>
    </>
  );
  const visibleIds = layout.order.filter((id) => !layout.hidden.includes(id));
  const isDefaultLayout = layout.hidden.length === 0 && layout.order.every((id, i) => id === DASH_SECTION_IDS[i]);

  return (
    <div className="dash-page">
      <Header title="Dashboard" />

      {/* ── 1. Welcome / daily overview ─────────────────────────────────── */}
      <div className="card" style={{ padding: '1rem 1.25rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '1.05rem', fontWeight: 700 }}>
            {greeting}, {profile?.name ?? 'there'} 👋
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>{dateLabel}</div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.55rem' }}>
            <StatPill>{summary.status === 'ok' ? `${summary.data?.current_streak ?? 0}-day streak` : summary.status === 'error' ? 'Streak —' : 'Streak …'}</StatPill>
            <StatPill>{today.status === 'ok' ? `${today.data?.evening.focus_minutes ?? 0} min focus today` : today.status === 'error' ? 'Focus today —' : 'Focus today …'}</StatPill>
            <StatPill>{summary.status === 'ok' ? `${summary.data?.weekly_focus_minutes ?? 0} min this week` : summary.status === 'error' ? 'This week —' : 'This week …'}</StatPill>
          </div>
          {/* DASH-1: counts and "All clear" appear only once the task, assignment and exam loads succeeded. */}
          {!coreLoading && (
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.45rem' }}>
              {overdueTasks.length > 0 && (
                <span className="dash-chip" style={toneStyle.danger}>⏰ {overdueTasks.length} task{overdueTasks.length === 1 ? '' : 's'} overdue</span>
              )}
              {dueTodayTasks.length > 0 && (
                <span className="dash-chip" style={toneStyle.warn}>📌 {dueTodayTasks.length} due today</span>
              )}
              {pastDueAssignments.length > 0 && (
                <span className="dash-chip" style={toneStyle.muted}>📝 {pastDueAssignments.length} assignments past due</span>
              )}
              {upcomingDeadlines.length > 0 && (
                <span className="dash-chip" style={toneStyle.warn}>📅 {upcomingDeadlines.length} upcoming deadline{upcomingDeadlines.length === 1 ? '' : 's'}</span>
              )}
              {allClear && <span className="dash-chip" style={toneStyle.muted}>All clear — nothing overdue or due 🎉</span>}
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

      {/* ── 1b. Phase 8 summary card: top three priorities and risk count (P8-08, decision 13) ── */}
      <div style={{ marginBottom: '1rem' }}>
        <IntelSummaryCard recommendations={data.recommendations} risk={data.risk} />
      </div>

      {/* ── 2. Next best action ─────────────────────────────────────────── */}
      <NextBestAction
        action={action}
        loading={actionState.loading && !action}
        incomplete={actionState.anyFailed}
      />

      {/* ── 2b. Exam readiness (DASH-4, P6-INT-1): buckets only; a short notice when it cannot be shown ── */}
      {readiness.status === 'ok' && readiness.data && <ExamReadinessCard data={readiness.data} />}
      {readiness.status === 'error' && (
        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0 0 1rem' }}>Exam readiness unavailable.</p>
      )}
      {readiness.status === 'empty' && (
        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0 0 1rem' }}>Exam readiness: not enough observed results yet.</p>
      )}

      {/* ── 2c. Daily loop (P6-INT-4): from the Today payload already loaded here; no extra request ── */}
      {today.status === 'ok' && today.data && (
        <div style={{ marginBottom: '1rem' }}>
          <DailyLoopSections
            data={today.data}
            excludeWeakTopicIds={(weekly.data?.weak_topics ?? []).map((w) => w.topic_id)}
          />
        </div>
      )}

      {/* ── 3. Overviews ────────────────────────────────────────────────── */}
      <div className="dashboard-grid-2col">
        {visibleIds.map((id, i) => cloneElement(sections[id], { controls: controlsFor(id, i, visibleIds.length) }))}
      </div>
      {!isDefaultLayout && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', margin: '-0.25rem 0 1rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
          {layout.hidden.length > 0 && <span>Hidden:</span>}
          {layout.hidden.map((id) => (
            <button key={id} type="button" className="btn btn-ghost btn-sm" aria-label={`Show ${SECTION_TITLES[id]}`} onClick={() => setHidden(id, false)}>
              ＋ {SECTION_TITLES[id]}
            </button>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" onClick={reset}>Reset layout</button>
        </div>
      )}

      {/* ── 4. Capture and context ──────────────────────────────────────── */}
      <div className="dashboard-grid-2col">
        <section className="page-section">
          <div className="dash-sec-head">
            <h2>Brain dump</h2>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>autosaves to your vault</span>
          </div>
          <BrainDumpWidget />
        </section>
        <section className="page-section">
          <div className="dash-sec-head">
            <h2>Reminders</h2>
          </div>
          <div className="card">
            <RemindersList />
          </div>
        </section>
      </div>
      <TodayCaptures />
      <div className="page-section">
        <EnrollmentBadge />
      </div>
    </div>
  );
};
