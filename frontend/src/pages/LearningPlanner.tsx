import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Skeleton, useConfirm } from '../design/ui';
import { ChevronLeft } from '../design/icons';
import { NewPlanForm, type PlanPayload } from '../components/learning/NewPlanForm';
import { PortswiggerStrip } from '../components/learning/PortswiggerStrip';
import { ProgressCard, RoadmapCard, SideCards } from '../components/learning/RoadmapPanels';
import { SavedPlans } from '../components/learning/SavedPlans';
import { ScheduleCard, type ScheduleParams } from '../components/learning/ScheduleCard';
import { SourceStructure } from '../components/learning/SourceStructure';
import { StudySessionCard } from '../components/learning/StudySessionCard';
import { fmtDate, needsReverify, withTask } from '../components/learning/helpers';
import { endpoints } from '../services/api';
import type { GapGoalInfo, LearningPlanDetail, LearningPlanSummary, LearningSchedule, LearningTask, PlanSessionState, PortswiggerSessionStatus } from '../services/api';
import '../components/learning/learning.css';

const LIST_KEY = ['learning-plans', 'list'] as const;
const SESSION_KEY = ['learning-plans', 'portswigger'] as const;

/** Learning paths panel (header-less: the hub's Page owns the h1). The open plan lives in `?plan=<id>`. */
export const LearningPlanner = () => {
  const [params, setParams] = useSearchParams();
  const planId = Number(params.get('plan')) || null;
  const confirm = useConfirm();

  const [notice, setNotice] = useState<string | null>(null);
  const [busyTask, setBusyTask] = useState<number | null>(null);
  // What the user typed as known / unknown: the roadmap build (a later click) reuses it.
  const [skills, setSkills] = useState<{ known: string[]; unknown: string[] }>({ known: [], unknown: [] });
  // A plan the server just returned (discover, create): the detail request reads it instead of asking again.
  const seed = useRef<LearningPlanDetail | null>(null);

  // List view: saved plans and the optional catalog goals for the form.
  const saved = useRequest<LearningPlanSummary[]>(LIST_KEY, () => endpoints.kb.learningPlans.list().then((r) => r.items), { enabled: !planId });
  // best-effort: the catalog goal select is optional, the form works without it.
  const goalsReq = useRequest<GapGoalInfo[]>(['kb', 'gaps', 'domains'], () => endpoints.kb.gaps.domains().then((r) => r.goals ?? []), { enabled: !planId, staleTime: 60_000 });

  // Detail view.
  const detail = useRequest<LearningPlanDetail>(planId ? ['learning-plans', planId] : null, async () => {
    const s = seed.current;
    if (s && s.id === planId) { seed.current = null; return s; }
    return (await endpoints.kb.learningPlans.get(planId as number)).plan;
  });
  const plan = detail.data;
  const generated = plan?.status === 'generated';
  const scheduleKey = ['learning-plans', planId, 'schedule'] as const;
  const scheduleReq = useRequest<LearningSchedule | null>(planId ? scheduleKey : null, () => endpoints.kb.learningPlans.schedule.get(planId as number).then((r) => r.schedule), { enabled: generated });
  const sessionReq = useRequest<PlanSessionState | null>(planId ? ['learning-plans', planId, 'session'] : null, () => endpoints.kb.learningPlans.planSession.state(planId as number).then((r) => r.session), { enabled: generated });
  const portswigger = useRequest<PortswiggerSessionStatus | null>(planId ? SESSION_KEY : null, () => endpoints.kb.learningPlans.session.status().then((r) => r.session), { staleTime: 30_000 });

  const open = (id: number) => { setNotice(null); setParams({ tab: 'paths', plan: String(id) }); };
  const back = () => { setNotice(null); setParams({ tab: 'paths' }); };
  /** Show a plan the server returned: in place when it is the open plan, else open it without a second GET. */
  const show = (p: LearningPlanDetail) => {
    if (p.id === planId) { detail.mutate(() => p); return; }
    seed.current = p;
    open(p.id);
  };

  const discover = useMutation((p: PlanPayload) => endpoints.kb.learningPlans.discover(p), { invalidate: [LIST_KEY], error: "Couldn't discover the source" });
  const create = useMutation((p: PlanPayload) => endpoints.kb.learningPlans.create(p), { invalidate: [LIST_KEY], error: "Couldn't generate the roadmap" });
  const roadmap = useMutation((id: number) => endpoints.kb.learningPlans.generate(id, skills), { invalidate: [LIST_KEY], error: "Couldn't build the roadmap" });
  const resync = useMutation((id: number) => endpoints.kb.learningPlans.resync(id), { error: "Couldn't re-sync the source" });
  const reverify = useMutation((id: number) => endpoints.kb.learningPlans.reverify(id), { error: "Couldn't re-verify the resources" });
  const login = useMutation((v: { email: string; password: string; remember: boolean }) => endpoints.kb.learningPlans.session.login(v), { error: "Couldn't sign in to PortSwigger" });
  const logout = useMutation((clear: boolean) => endpoints.kb.learningPlans.session.logout(clear ? { clear_credentials: true } : undefined), { error: "Couldn't sign out" });
  const toggle = useMutation(
    (task: LearningTask) => endpoints.kb.learningPlans.toggleTask(planId as number, task.id, !task.done),
    {
      invalidate: planId ? [scheduleKey] : [],
      optimistic: { key: ['learning-plans', planId], update: (prev: LearningPlanDetail, task) => withTask(prev, { ...(task as LearningTask), done: !(task as LearningTask).done }) },
      error: "Couldn't update the task",
    },
  );
  const startSession = useMutation((taskId?: number) => endpoints.kb.learningPlans.planSession.start(planId as number, taskId ? { task_id: taskId } : {}), { error: "Couldn't start the study session" });
  const completeSession = useMutation((sessionId: number) => endpoints.kb.learningPlans.planSession.complete(planId as number, sessionId), { error: "Couldn't complete the study session" });
  const buildSchedule = useMutation((p: ScheduleParams) => endpoints.kb.learningPlans.schedule.create(planId as number, p), { error: "Couldn't build the study schedule" });
  const clearSchedule = useMutation(() => endpoints.kb.learningPlans.schedule.remove(planId as number), { success: 'Study schedule cleared. Rebuild it whenever you like.', error: "Couldn't clear the study schedule" });
  const removePlan = useMutation((p: { id: number; goal: string }) => endpoints.kb.learningPlans.remove(p.id), { invalidate: [LIST_KEY], success: (_r, p) => `Deleted the learning plan “${p.goal}”`, error: "Couldn't delete the plan" });

  const busy = [discover, create, roadmap, resync, reverify].some((m) => m.isPending);
  const sessionBusy = startSession.isPending || completeSession.isPending;

  const onDiscover = async (p: PlanPayload) => {
    setSkills({ known: p.known, unknown: p.unknown });
    setNotice(null);
    const r = await discover.mutate(p);
    if (!r.ok) return;
    show(r.data.plan);
    setNotice(
      r.data.plan.source.report.paths_discovered > 0
        ? `Discovered ${r.data.plan.source.report.paths_discovered} learning path(s) from the source. Review the structure below, then build your roadmap.`
        : 'Discovery found no learning-path index at that URL. The submitted resources were persisted directly.',
    );
  };
  const onGenerate = async (p: PlanPayload) => {
    setSkills({ known: p.known, unknown: p.unknown });
    setNotice(null);
    const r = await create.mutate(p);
    if (!r.ok) return;
    show(r.data.plan);
    setNotice(r.data.plan.engine === 'ai' ? 'Roadmap generated (AI-assisted)' : 'Roadmap generated (deterministic: AI off or unreachable)');
  };
  const onBuildRoadmap = async () => {
    if (!plan) return;
    setNotice(null);
    const r = await roadmap.mutate(plan.id);
    if (!r.ok) return;
    show(r.data.plan);
    setNotice(r.data.plan.engine === 'ai' ? 'Roadmap built from the discovered structure (AI-assisted)' : 'Roadmap built from the discovered structure (deterministic: AI off or unreachable)');
  };
  const onResync = async () => {
    if (!plan) return;
    setNotice(null);
    const r = await resync.mutate(plan.id);
    if (!r.ok) return;
    show(r.data.plan);
    const x = r.data.resync;
    const bits = [`Re-crawled ${x.urls_checked} source URL(s)`, `${x.paths_added.length} new path(s) discovered`, `${x.paths_refreshed} refreshed`];
    if (x.paths_removed.length) bits.push(`${x.paths_removed.length} no longer on the source`);
    if (x.errors.length) bits.push(`${x.errors.length} error(s)`);
    setNotice(`Plan re-synced: ${bits.join(' · ')}. Your roadmap was not changed.`);
  };
  const onReverify = async () => {
    if (!plan) return;
    const r = await reverify.mutate(plan.id);
    if (!r.ok) return;
    show(r.data.plan);
    const x = r.data.reverify;
    setNotice(`Re-checked ${x.paths_rechecked} path page(s) with your session · unlocked ${x.resources_unlocked} gated URL(s) · verified ${x.resources_verified}, failed ${x.resources_failed}.`);
  };
  const onLogin = async (v: { email: string; password: string; remember: boolean }): Promise<string | null> => {
    const r = await login.mutate(v);
    if (!r.ok) return r.error.userMessage;
    portswigger.mutate(() => r.data.session);
    setNotice('PortSwigger account connected. Re-verify the gated resources below to unlock their URLs.');
    return null;
  };
  const onLogout = async (clear: boolean) => {
    const r = await logout.mutate(clear);
    if (!r.ok) return;
    portswigger.mutate(() => r.data.session);
    setNotice(clear ? 'PortSwigger account disconnected.' : 'PortSwigger session signed out. Credentials kept for one-click reconnect.');
  };

  const onToggle = async (task: LearningTask) => {
    setBusyTask(task.id);
    const r = await toggle.mutate(task);
    setBusyTask(null);
    if (r.ok) detail.mutate((prev) => (prev ? withTask(prev, r.data.task) : prev));
  };
  const toggleById = (taskId: number) => { const t = plan?.tasks.find((x) => x.id === taskId); if (t) void onToggle(t); };

  const onStart = async (taskId?: number) => {
    setNotice(null);
    const r = await startSession.mutate(taskId);
    if (!r.ok) return;
    sessionReq.mutate(() => r.data.state);
    setNotice(`Study session started on: ${r.data.session.practice_task ?? 'your next task'}`);
  };
  const onComplete = async () => {
    const live = sessionReq.data?.live_session;
    if (!live) return;
    setNotice(null);
    const r = await completeSession.mutate(live.id);
    if (!r.ok) return;
    const x = r.data;
    sessionReq.mutate(() => ({ plan_id: x.plan_id, live_session: x.live_session, last_session: x.last_session, next_task: x.next_task, progress: x.progress, completed: x.completed }));
    setNotice(
      x.task_completed
        ? `Session complete. Task done (${x.progress.done_tasks}/${x.progress.total_tasks}). ${x.next_task ? `Next: ${x.next_task.title}` : 'All tasks complete!'}`
        : 'Session complete.',
    );
    // Progress, the next task and the schedule's done/stale flags changed on the server.
    detail.reload();
    scheduleReq.reload();
  };

  const onCreateSchedule = async (p: ScheduleParams) => {
    setNotice(null);
    const r = await buildSchedule.mutate(p);
    if (!r.ok) return;
    const s = r.data.schedule;
    scheduleReq.mutate(() => s);
    if (s.proposed) { setNotice('Proposed a new schedule. Nothing changes until you accept it.'); return; }
    const d = s.stats.days;
    setNotice(
      s.engine === 'ai'
        ? `Study plan built from your routine (${d} day${d === 1 ? '' : 's'}, ~${s.stats.total_hours}h total), AI-assisted.`
        : `Study plan built (${d} day${d === 1 ? '' : 's'}, ~${s.stats.total_hours}h total).`,
    );
  };
  const onClearSchedule = async () => {
    const ok = await confirm({ title: 'Clear the study schedule?', message: 'The day-by-day layout is removed. Your roadmap and progress stay, and you can build a new schedule any time.', confirmLabel: 'Clear schedule' });
    if (!ok) return;
    const r = await clearSchedule.mutate();
    if (r.ok) scheduleReq.mutate(() => null);
  };

  const onDelete = async (p: { id: number; goal: string }) => {
    const ok = await confirm({ title: `Delete “${p.goal}”?`, message: 'The learning plan and its progress are deleted. This can’t be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    const r = await removePlan.mutate(p);
    if (r.ok && p.id === planId) back();
  };

  const noticeEl = notice && <p className="lp-notice" role="status"><span className="lp-notice-body">{notice}</span></p>;

  if (!planId) {
    return (
      <div className="lp">
        <p className="lp-intro">
          Give it a goal and a learning-platform URL (e.g. <code>https://portswigger.net/web-security/learning-paths</code>). The planner crawls the site,
          discovers its real learning paths and resources (<strong>Source Structure</strong>), then builds your personalised
          roadmap on top of them. Only resources actually fetched from the site are labeled <strong>CRAWLED</strong>. Anything
          else is labeled honestly (<strong>DISCOVERED</strong>, <strong>SIGN-IN REQUIRED</strong>, <strong>HTTP ERROR</strong>, …).
        </p>
        {noticeEl}
        <NewPlanForm
          goals={goalsReq.data ?? []}
          busy={discover.isPending ? 'discover' : create.isPending ? 'generate' : null}
          anyBusy={busy}
          onDiscover={(p) => void onDiscover(p)}
          onGenerate={(p) => void onGenerate(p)}
        />
        <section className="lp-card" aria-labelledby="lp-saved-title">
          <h2 id="lp-saved-title" className="lp-card-title">Saved plans</h2>
          <PageState
            request={saved}
            what="saved plans"
            skeleton={<Skeleton height="2.5rem" />}
            empty={{ title: 'No plans yet', description: 'Generate one above.' }}
          >
            {(items) => <SavedPlans plans={items} onOpen={open} onDelete={(p) => void onDelete(p)} />}
          </PageState>
        </section>
      </div>
    );
  }

  return (
    <div className="lp">
      <div className="lp-detail-head">
        <Button size="sm" variant="ghost" leadingIcon={<ChevronLeft size={16} />} onClick={back}>All plans</Button>
        {plan && <Button size="sm" variant="ghost" onClick={() => void onDelete({ id: plan.id, goal: plan.goal })}>Delete plan</Button>}
      </div>
      {noticeEl}
      <PageState request={detail} what="learning plan" skeleton={<div className="lp"><Skeleton height="3rem" /><Skeleton height="12rem" /></div>}>
        {(p) => (
          <>
            <div className="lp-detail-title">
              <h2 className="ds-title-section">{p.goal}</h2>
              <p className="lp-row lp-small">
                <span>Created {fmtDate(p.created_at)}</span>
                {p.status === 'generated' && <span>Generated {fmtDate(p.generated_at)}</span>}
                <Badge tone={p.engine === 'ai' ? 'primary' : 'warning'} icon={false}>{p.engine === 'ai' ? 'AI-assisted' : 'deterministic'}</Badge>
              </p>
            </div>

            <SourceStructure
              plan={p}
              busy={busy}
              building={roadmap.isPending}
              resyncing={resync.isPending}
              onBuild={() => void onBuildRoadmap()}
              onResync={() => void onResync()}
              session={
                <PortswiggerStrip
                  session={portswigger.data ?? null}
                  needsReverify={needsReverify(p)}
                  busy={login.isPending || logout.isPending}
                  planBusy={busy}
                  reverifying={reverify.isPending}
                  onLogin={onLogin}
                  onLogout={(clear) => void onLogout(clear)}
                  onReverify={() => void onReverify()}
                />
              }
            />

            {p.status === 'generated' && (
              <>
                <ProgressCard plan={p} />
                <StudySessionCard
                  state={sessionReq.data ?? null}
                  busy={sessionBusy}
                  starting={startSession.isPending}
                  completing={completeSession.isPending}
                  onStart={() => void onStart()}
                  onComplete={() => void onComplete()}
                />
                <PageState
                  request={scheduleReq}
                  what="the study schedule"
                  isEmpty={() => false}
                  skeleton={<Skeleton height="8rem" />}
                >
                  {(schedule) => (
                    <ScheduleCard
                      // Remount when a different schedule arrives so the form starts from its parameters.
                      key={schedule?.generated_at ?? 'none'}
                      planId={p.id}
                      schedule={schedule}
                      busy={buildSchedule.isPending || clearSchedule.isPending}
                      building={buildSchedule.isPending}
                      sessionLocked={sessionBusy || sessionReq.data?.live_session != null}
                      busyTaskId={busyTask}
                      onCreate={(sp) => void onCreateSchedule(sp)}
                      onClear={() => void onClearSchedule()}
                      onSchedule={(s) => scheduleReq.mutate(() => s)}
                      onToggle={toggleById}
                      onStartTask={(id) => void onStart(id)}
                    />
                  )}
                </PageState>
                <div className="lp-columns">
                  <RoadmapCard plan={p} busyTaskId={busyTask} onToggle={(t) => void onToggle(t)} />
                  <SideCards plan={p} />
                </div>
              </>
            )}
          </>
        )}
      </PageState>
    </div>
  );
};
