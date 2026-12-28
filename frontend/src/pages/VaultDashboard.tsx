import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, ErrorState, LoadingState, SectionHeader, Skeleton, TabPanel, Tabs } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { emit, on } from '../data/events';
import { invalidate } from '../data/cache';
import { HabitHeatmapCard } from '../components/vault/HabitHeatmapCard';
import { HabitStreakCard } from '../components/vault/HabitStreakCard';
import { HeatmapCarousel } from '../components/vault/HeatmapCarousel';
import { PerformanceWidget } from '../components/vault/PerformanceWidget';
import { ProjectCard } from '../components/vault/ProjectCard';
import { ProjectDetail } from '../components/vault/ProjectDetail';
import { ProjectModal } from '../components/vault/ProjectModal';
import { TaskCard } from '../components/vault/TaskCard';
import { TaskCreateModal } from '../components/shared/TaskCreateModal';
import { WeekProgressStrip } from '../components/vault/WeekProgressStrip';
import { WeeklyCalendarRow } from '../components/vault/WeeklyCalendarRow';
import { toIso, type LogEntry } from '../utils/vaultDates';
import { today as fToday, unrelated as fUnrelated, thisWeek as fThisWeek, inbox as fInbox, completed as fCompleted } from '../utils/vaultFilters';
import { sortTasks } from '../utils/taskUtils';
import { endpoints, type Project, type ProjectSummary, type Task } from '../services/api';
import '../components/taskmanager/tasks.css';

const TAB_KEY = 'slos-vault-active-tab';
const LISTS = [
  { id: 'today', label: 'Today', filter: fToday },
  { id: 'unrelated', label: 'Unrelated Tasks', filter: fUnrelated },
  { id: 'week', label: "This Week's Progress", filter: fThisWeek },
  { id: 'inbox', label: 'Inbox', filter: fInbox },
  { id: 'completed', label: 'Completed', filter: fCompleted },
] as const;
type ListId = (typeof LISTS)[number]['id'];

const EMPTY_SUMMARY: ProjectSummary = { total_tasks: 0, incomplete_tasks: 0, days_to_go: null, deadline_status: 'No deadline' };

const BoardSkeleton = () => (
  <div className="tk-page" aria-busy="true">
    <LoadingState label="Loading…" />
    <div className="tk-panel tk-skeleton-rows"><Skeleton height="1.25rem" width="40%" /><Skeleton height="3rem" /></div>
    <div className="tk-panel tk-skeleton-rows"><Skeleton height="1.25rem" width="30%" /><Skeleton height="1rem" /><Skeleton height="1rem" width="80%" /></div>
  </div>
);

const readInitialList = (param: string | null): ListId => {
  const byParam = LISTS.find((l) => l.id === param);
  if (byParam) return byParam.id;
  try {
    const stored = localStorage.getItem(TAB_KEY);
    return LISTS.find((l) => l.label === stored)?.id ?? 'today';
  } catch {
    return 'today';
  }
};

/**
 * Board tab of the Projects hub: today's pulse, task views, week, projects with their drill-down, and the
 * habit rows that feed the pulse (those cards belong to the Habits package and are used as they are).
 */
export const VaultDashboard = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const summary = useRequest(['vault', 'summary'], () => endpoints.vault.summary());
  const habits = useRequest(['habits'], () => endpoints.habits.list());
  const tasks = useRequest(['tasks'], () => endpoints.tasks.list());
  const projects = useRequest(['projects'], () => endpoints.projects.list());
  const calendar = useRequest(['vault', 'calendar'], () => endpoints.vault.calendar());
  // Best-effort extras: a failed heatmap/summary batch leaves empty grids / no counts, never a wrong number.
  const heatmaps = useRequest<Record<number, LogEntry[]>>(['habits', 'heatmaps'], async () => {
    const store: Record<number, LogEntry[]> = {};
    for (const [id, hm] of Object.entries(await endpoints.habits.heatmaps().catch(() => ({})))) store[Number(id)] = hm.days;
    return store;
  });
  const projectSums = useRequest<Record<string, ProjectSummary>>(['projects', 'summaries'], () => endpoints.projects.summaries().catch(() => ({})));
  const firstHabitId = habits.data?.[0]?.id;
  const firstStats = useRequest(firstHabitId == null ? null : ['habits', 'stats', firstHabitId], () => endpoints.habits.stats(firstHabitId as number));

  const [listId, setListId] = useState<ListId>(() => readInitialList(searchParams.get('list')));
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [projectDialog, setProjectDialog] = useState<{ project: Project | null } | null>(null);
  const [drillProject, setDrillProject] = useState<Project | null>(null);

  usePageActions(
    <>
      <Button variant="secondary" onClick={() => setProjectDialog({ project: null })}>New project</Button>
      <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => setShowCreate(true)}>New task</Button>
    </>,
  );

  const critical = [summary, habits, tasks, projects, calendar];
  const loading = critical.some((r) => r.status === 'loading') || heatmaps.status === 'loading' || projectSums.status === 'loading';
  const failed = critical.filter((r) => r.status === 'error');

  // The Projects tab links here with ?project=<id>: open that project's drill-down once, after the page has
  // rendered (a drill-down opened early gets scrolled into view and then pushed off-screen).
  const projectParam = searchParams.get('project');
  const openedFromParam = useRef(false);
  useEffect(() => {
    if (loading || openedFromParam.current || !projectParam) return;
    const match = projects.data?.find((p) => String(p.id) === projectParam);
    if (match) {
      openedFromParam.current = true;
      setDrillProject(match);
    }
  }, [loading, projects.data, projectParam]);

  // Habit changes made elsewhere refresh the rows here.
  useEffect(() => on('habits:changed', () => { invalidate(['habits']); }), []);

  const changeList = (id: string) => {
    const next = LISTS.find((l) => l.id === id);
    if (!next) return;
    setListId(next.id);
    try { localStorage.setItem(TAB_KEY, next.label); } catch { /* storage unavailable */ }
    setSearchParams((prev) => { const p = new URLSearchParams(prev); p.set('list', next.id); return p; }, { replace: true });
  };

  const allTasks = useMemo(() => tasks.data ?? [], [tasks.data]);
  const projectList = useMemo(() => projects.data ?? [], [projects.data]);
  const projectNames = useMemo(() => Object.fromEntries(projectList.map((p) => [p.id, p.name])) as Record<number, string>, [projectList]);
  const counts = useMemo(() => Object.fromEntries(LISTS.map((l) => [l.id, l.filter(allTasks).length])) as Record<ListId, number>, [allTasks]);
  const shown = sortTasks(LISTS.find((l) => l.id === listId)?.filter(allTasks) ?? [], 'due');

  const complete = useMutation((taskId: number) => endpoints.tasks.update(taskId, { status: 'Completed' }), {
    invalidate: [['tasks'], ['vault']],
    optimistic: { key: ['tasks'], update: (prev: Task[], id) => prev.map((t) => (t.id === id ? { ...t, status: 'Completed' } : t)) },
    success: 'Task marked as completed',
    error: "Couldn't complete the task",
  });

  const logToday = useMutation((habitId: number) => endpoints.habits.logToday(habitId), {
    invalidate: [['habits'], ['vault']], success: 'Habit logged today', error: "Couldn't log the habit",
  });
  const onLogToday = async (habitId: number) => {
    // Keep the Habits page in sync with this log.
    if ((await logToday.mutate(habitId)).ok) emit('habits:changed');
  };

  const undoToday = useMutation(
    async (habitId: number) => {
      // Flip today's log: fetch the log list (it has ids), then delete today's if present.
      const logs = await endpoints.habits.logs(habitId);
      const log = logs.find((l) => l.date === toIso(new Date()));
      if (log) await endpoints.habits.deleteLog(log.id);
      return Boolean(log);
    },
    { invalidate: [['habits'], ['vault']], success: (removed) => (removed ? "Today's log removed" : 'Nothing to undo for today'), error: "Couldn't undo the habit" },
  );

  const afterTaskSaved = () => { setEditingTask(null); setShowCreate(false); };
  const afterProjectSaved = () => setProjectDialog(null);

  return (
    <div className="tk-page">
      {failed.length > 0 && (
        <ErrorState
          compact
          title="Couldn't load some board data"
          message={failed[0].error?.userMessage}
          onRetry={() => failed.forEach((r) => r.reload())}
          retrying={failed.some((r) => r.isFetching)}
        />
      )}

      {loading ? <BoardSkeleton /> : (
        <>
          <div className="bd-top">
            {summary.data && (
              <PerformanceWidget
                date={new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                overdueTasks={summary.data.overdue_tasks}
                overdueLastWeek={summary.data.overdue_last_week ?? null}
                streakGraph={firstStats.data?.streak_graph ?? []}
              />
            )}
            {(summary.data?.current_week_streaks.length ?? 0) > 0 && (
              <section className="tk-panel" aria-label="Current streaks">
                <SectionHeader level={2} title="Current streaks" />
                <ul className="bd-streaks">
                  {summary.data?.current_week_streaks.map((s) => (
                    <li key={s.habit}>{s.habit}: {s.streak}-day streak</li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <nav className="bd-links" aria-label="Related pages">
            <Link to="/habits" className="ds-btn ds-btn-ghost ds-btn-sm">Habits</Link>
            <Link to="/goals" className="ds-btn ds-btn-ghost ds-btn-sm">Goals</Link>
            <Link to="/settings?tab=data" className="ds-btn ds-btn-ghost ds-btn-sm">Vault database</Link>
          </nav>

          <section className="tk-panel" aria-label="Tasks">
            <SectionHeader level={2} title="Tasks" description="Your tasks by view. Counts are tasks that are not done, except Completed." />
            <Tabs
              items={LISTS.map((l) => ({ id: l.id, label: l.label, count: counts[l.id] }))}
              value={listId}
              onChange={changeList}
              label="Task views"
            >
              <TabPanel id={listId}>
                {listId === 'week' && <WeekProgressStrip tasks={allTasks} />}
                <ul className="bd-tasks">
                  {shown.length === 0 && <li className="tk-muted">No tasks in this view.</li>}
                  {shown.map((t) => (
                    <TaskCard
                      key={t.id}
                      task={t}
                      projectName={t.project_id != null ? projectNames[t.project_id] : undefined}
                      onComplete={(id) => void complete.mutate(id)}
                      onEdit={setEditingTask}
                    />
                  ))}
                </ul>
              </TabPanel>
            </Tabs>
          </section>

          {calendar.data && (
            <section className="tk-panel" aria-label="This week">
              <SectionHeader level={2} title="This week" />
              <WeeklyCalendarRow
                days={calendar.data.days.map((d) => ({ date: d.date, label: d.label, tasks: d.tasks }))}
                onComplete={(id) => void complete.mutate(id)}
              />
            </section>
          )}

          <section aria-label="Projects" className="bd-projects-section">
            <SectionHeader level={2} title="Project Manager" actions={<Link to="/projects" className="ds-btn ds-btn-ghost ds-btn-sm">All projects</Link>} />
            {projectList.length === 0 ? (
              <p className="tk-panel tk-muted">No projects yet. Use “New project” to create one.</p>
            ) : (
              <ul className="pj-grid">
                {projectList.map((p) => (
                  <ProjectCard
                    key={p.id}
                    project={p}
                    summary={projectSums.data?.[p.id] ?? EMPTY_SUMMARY}
                    active={drillProject?.id === p.id}
                    onEdit={(proj) => setProjectDialog({ project: proj })}
                    onDrill={(proj) => setDrillProject(proj)}
                  />
                ))}
              </ul>
            )}
            {drillProject !== null && <ProjectDetail projectId={drillProject.id} onClose={() => setDrillProject(null)} />}
          </section>

          <section className="tk-panel" aria-label="Habits">
            <SectionHeader level={2} title="Habits" description="Today's streaks. Manage habits on the Habits page." actions={<Link to="/habits" className="ds-btn ds-btn-ghost ds-btn-sm">Open Habits</Link>} />
            {(habits.data ?? []).length === 0 ? (
              <p className="tk-muted">No habits yet. Add one on the Habits page to start tracking.</p>
            ) : (
              <>
                <div className="vault-grid vault-grid-fixed">
                  {(habits.data ?? []).slice(0, 4).map((h) => (
                    <HabitStreakCard
                      key={h.id}
                      habit={h}
                      logs={heatmaps.data?.[h.id] ?? []}
                      onLog={(id) => void onLogToday(id)}
                      onToggleToday={(id) => void undoToday.mutate(id)}
                    />
                  ))}
                </div>
                <div className="bd-subsection"><SectionHeader level={3} title="Daily habit tracking" /></div>
                <HeatmapCarousel label="Habit heatmaps">
                  {(habits.data ?? []).slice(0, 4).map((h) => (
                    <div key={h.id} className="heatmap-carousel-item bd-heatmap-item">
                      <HabitHeatmapCard habit={h} days={heatmaps.data?.[h.id] ?? []} onComplete={(id) => void onLogToday(id)} />
                    </div>
                  ))}
                </HeatmapCarousel>
              </>
            )}
          </section>
        </>
      )}

      {(editingTask || showCreate) && (
        <TaskCreateModal projects={projectList} task={editingTask} onClose={afterTaskSaved} onSaved={afterTaskSaved} />
      )}
      {projectDialog && (
        <ProjectModal project={projectDialog.project} onClose={afterProjectSaved} onSaved={afterProjectSaved} />
      )}
    </div>
  );
};
