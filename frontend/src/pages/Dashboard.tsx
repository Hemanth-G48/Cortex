import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { endpoints } from '../services/api';
import { useProfile } from '../hooks/useProfile';
import { useDashboardData, type Source } from '../hooks/useDashboardData';
import { DASH_SECTION_IDS, useDashboardLayout, type DashSectionId } from '../hooks/useDashboardLayout';
import { localIso } from '../utils/localDate';
import { usePageActions } from '../app/pageContext';
import { useMutation } from '../data/useMutation';
import { Badge, Button, Checkbox, IconButton } from '../design/ui';
import { ArrowDown, ArrowUp, Plus, X } from '../design/icons';
import { BrainDumpWidget } from '../components/BrainDumpWidget';
import { RemindersList } from '../components/taskmanager/RemindersList';
import { EnrollmentBadge } from '../components/dashboard/EnrollmentBadge';
import { TodayCaptures } from '../components/kb/TodayCaptures';
import { DashSection, type DashItem } from '../components/dashboard/DashSection';
import { NextBestAction } from '../components/dashboard/NextBestAction';
import { ExamReadinessCard } from '../components/dashboard/ExamReadinessCard';
import { DailyLoopSections } from '../components/today/DailyLoopSections';
import { useExamReadiness } from '../hooks/useExamReadiness';
import { byPriorityThenDue, dueInfo, friendlyError, pickNextAction, recommendationReason } from '../components/dashboard/dashUtils';
import { StateLabel } from '../components/shared/mastery/StateLabel';
import { stateLabel } from '../components/shared/mastery/stateLabels';
import { IntelSummaryCard } from '../components/dashboard/IntelSummaryCard';
import type { Task } from '../services/api';
import '../components/dashboard/dash.css';

/**
 * Overview: a calm, decision-oriented page.
 *
 *  1. Welcome card: greeting, date, streak and focus time, counts that matter.
 *  2. Next best action: one thing to do now, with the reason it was picked.
 *  3. Four overviews (today's plan, learning, deadlines, habits), at most three
 *     items each with "View all". Each loads on its own: a failed source shows
 *     an error with Retry, never an empty state or "All clear".
 *  4. Priorities and risk, exam readiness, the daily loop, then capture and context
 *     (brain dump, reminders, captured today, enrolment).
 *
 * Every read goes through a shared request key (see useDashboardData), so the cards here and the
 * My Day cards join one in-flight request.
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
  <Badge tone="neutral" icon={false}>{children}</Badge>
);

export const Dashboard = () => {
  const { profile } = useProfile();
  const data = useDashboardData();
  const { layout, move, setHidden, reset } = useDashboardLayout();
  const readiness = useExamReadiness();
  const { tasks, assignments, exams, today, weekly, summary, habits } = data;
  const [actionError, setActionError] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<number | null>(null);

  usePageActions(<Link className="ds-btn ds-btn-primary ds-btn-md" to="/today">Open My Day</Link>);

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

  // Completing a task is a single-record, idempotent write: the list reloads through the shared key.
  const complete = useMutation((t: Task) => endpoints.tasks.update(t.id, { status: 'Completed' }), {
    invalidate: [['tasks']],
    error: 'Could not complete the task',
  });
  const completeTask = async (t: Task) => {
    setActionError(null);
    setCompletingId(t.id);
    const res = await complete.mutate(t);
    setCompletingId(null);
    if (!res.ok) setActionError(`Could not complete the task. Try again. (${friendlyError(res.error)})`);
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
        <Checkbox
          label={<span className="ds-sr-only">{t.title}</span>}
          aria-label={`Complete ${t.title}`}
          checked={completingId === t.id}
          disabled={completingId !== null}
          onChange={() => void completeTask(t)}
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
  // The weak-topic list has no reasons; the recommendation for the same topic (My Day's payload) does.
  const recByTopic = new Map((today.data?.morning.next_actions ?? []).map((r) => [r.topic_id, r]));
  const learningItems: DashItem[] = [
    ...(reviewsDue.length > 0
      ? [{
          key: 'reviews',
          title: `${reviewsDue.length} review${reviewsDue.length === 1 ? '' : 's'} due`,
          to: '/today', // DASH-3: the due-review list lives on My Day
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
      chip: h.current_streak > 0 ? { label: `${h.current_streak}-day streak`, tone: 'muted' as const } : undefined,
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
        summary={actionError ? <span role="alert" className="md-note is-error">{actionError}</span> : scheduleLine}
        notice={today.status === 'error' ? { text: 'Schedule unavailable.', onRetry: today.reload } : null}
      />
    ),
    learning: (
      <DashSection
        key="learning"
        title="Learning"
        viewAll={{ to: '/today?tab=week', label: 'View all' }}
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
        emptyText={goodHabits.length === 0 ? 'No habits yet. Add one in Habits.' : 'All habits logged today.'}
        loading={habits.status === 'loading'}
        error={habits.status === 'error' ? loadErr('your habits') : null}
        onRetry={habits.reload}
        summary={goodHabits.length > 0 ? `${goodHabits.length - habitItems.length} of ${goodHabits.length} logged today` : null}
      />
    ),
  };

  // PERS-2: native buttons, so Enter and Space work; no drag, no widget framework. They appear on
  // hover and keyboard focus of the card and stay in the tab order.
  const controlsFor = (id: DashSectionId, visibleIndex: number, visibleCount: number) => (
    <>
      <IconButton size="sm" aria-label={`Move ${SECTION_TITLES[id]} up`} disabled={visibleIndex === 0} onClick={() => move(id, 'up')}>
        <ArrowUp size={14} aria-hidden="true" />
      </IconButton>
      <IconButton size="sm" aria-label={`Move ${SECTION_TITLES[id]} down`} disabled={visibleIndex === visibleCount - 1} onClick={() => move(id, 'down')}>
        <ArrowDown size={14} aria-hidden="true" />
      </IconButton>
      <IconButton size="sm" aria-label={`Hide ${SECTION_TITLES[id]}`} onClick={() => setHidden(id, true)}>
        <X size={14} aria-hidden="true" />
      </IconButton>
    </>
  );
  const visibleIds = layout.order.filter((id) => !layout.hidden.includes(id));
  const isDefaultLayout = layout.hidden.length === 0 && layout.order.every((id, i) => id === DASH_SECTION_IDS[i]);

  return (
    <div className="md-stack">
      {/* ── 1. Welcome / daily overview ─────────────────────────────────── */}
      <section className="md-card" aria-label="Today at a glance">
        <div className="md-hero-title">{greeting}, {profile?.name ?? 'there'}</div>
        <div className="md-hero-date">{dateLabel}</div>
        <div className="md-chips">
          <StatPill>{summary.status === 'ok' ? `${summary.data?.current_streak ?? 0}-day streak` : summary.status === 'error' ? 'Streak —' : 'Streak …'}</StatPill>
          <StatPill>{today.status === 'ok' ? `${today.data?.evening.focus_minutes ?? 0} min focus today` : today.status === 'error' ? 'Focus today —' : 'Focus today …'}</StatPill>
          <StatPill>{summary.status === 'ok' ? `${summary.data?.weekly_focus_minutes ?? 0} min this week` : summary.status === 'error' ? 'This week —' : 'This week …'}</StatPill>
        </div>
        {/* DASH-1: counts and "All clear" appear only once the task, assignment and exam loads succeeded. */}
        {!coreLoading && (
          <div className="md-chips">
            {overdueTasks.length > 0 && (
              <Badge tone="danger">{overdueTasks.length} task{overdueTasks.length === 1 ? '' : 's'} overdue</Badge>
            )}
            {dueTodayTasks.length > 0 && (
              <Badge tone="warning">{dueTodayTasks.length} due today</Badge>
            )}
            {pastDueAssignments.length > 0 && (
              <Badge tone="neutral" icon={false}>{pastDueAssignments.length} assignments past due</Badge>
            )}
            {upcomingDeadlines.length > 0 && (
              <Badge tone="warning">{upcomingDeadlines.length} upcoming deadline{upcomingDeadlines.length === 1 ? '' : 's'}</Badge>
            )}
            {allClear && <Badge tone="success">All clear — nothing overdue or due</Badge>}
          </div>
        )}
      </section>

      {/* ── 2. Next best action ─────────────────────────────────────────── */}
      <NextBestAction
        action={action}
        loading={actionState.loading && !action}
        incomplete={actionState.anyFailed}
      />

      {/* ── 3. Overviews ────────────────────────────────────────────────── */}
      <div className="md-grid-2">
        {visibleIds.map((id, i) => cloneElement(sections[id], { controls: controlsFor(id, i, visibleIds.length) }))}
      </div>
      {!isDefaultLayout && (
        <div className="md-chips" aria-label="Layout">
          {layout.hidden.length > 0 && <span className="md-meta">Hidden:</span>}
          {layout.hidden.map((id) => (
            <Button key={id} size="sm" variant="ghost" aria-label={`Show ${SECTION_TITLES[id]}`} leadingIcon={<Plus size={14} aria-hidden="true" />} onClick={() => setHidden(id, false)}>
              {SECTION_TITLES[id]}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={reset}>Reset layout</Button>
        </div>
      )}

      {/* ── 4. Intelligence and context ─────────────────────────────────── */}
      <div className="md-columns">
        <div className="md-col">
          {/* Priorities and risk (P8-08, decision 13) */}
          <IntelSummaryCard recommendations={data.recommendations} risk={data.risk} />

          {/* Exam readiness (DASH-4, P6-INT-1): buckets only; a short notice when it cannot be shown */}
          {readiness.status === 'ok' && readiness.data && <ExamReadinessCard data={readiness.data} />}
          {readiness.status === 'error' && (
            <div className="md-card md-notice-card">
              <p className="md-meta">Exam readiness unavailable. <Button size="sm" variant="ghost" aria-label="Retry exam readiness" onClick={readiness.reload}>Retry</Button></p>
            </div>
          )}
          {readiness.status === 'empty' && (
            <div className="md-card md-notice-card">
              <p className="md-meta">Exam readiness: not enough observed results yet.</p>
            </div>
          )}

          {/* Daily loop (P6-INT-4): from the My Day payload already loaded here; no extra request */}
          {today.status === 'ok' && today.data && (
            <DailyLoopSections
              data={today.data}
              excludeWeakTopicIds={(weekly.data?.weak_topics ?? []).map((w) => w.topic_id)}
            />
          )}
          <EnrollmentBadge />
        </div>

        <div className="md-col">
          <BrainDumpWidget />
          <section className="md-card" aria-label="Reminders">
            <div className="md-card-head"><h2 className="md-card-title">Reminders</h2></div>
            <RemindersList />
          </section>
          <TodayCaptures />
        </div>
      </div>
    </div>
  );
};
