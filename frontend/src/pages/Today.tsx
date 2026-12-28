import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Checkbox, EmptyState, ErrorState, Skeleton } from '../design/ui';
import { usePageActions } from '../app/pageContext';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { LearningJournalCard } from '../components/today/LearningJournalCard';
import { StateLabel } from '../components/shared/mastery/StateLabel';
import { DailyLoopSections } from '../components/today/DailyLoopSections';
import { PrioritiesSection } from '../components/today/PrioritiesSection';
import { RiskSection } from '../components/today/RiskSection';
import { DayPlanSection } from '../components/today/DayPlanSection';
import { LearningProgressSection } from '../components/today/LearningProgressSection';
import { InsightsSection } from '../components/today/InsightsSection';
import { friendlyError, loadError } from '../components/dashboard/dashUtils';
import { endpoints, dayApi, dailyScheduleApi, type MicroSession } from '../services/api';
import '../components/dashboard/dash.css';

// Calm density: a busy vault can capture dozens of notes a day; the rest is one click away.
const CAPTURED_PREVIEW = 8;
const TODAY_KEY = ['today', 'overview'] as const;

const DeadlineIcon = ({ kind }: { kind: string }) => <span className="ds-meta">{kind === 'exam' ? 'Exam' : kind === 'assignment' ? 'Assignment' : 'Task'}</span>;

export const Today = () => {
  const overview = useRequest(TODAY_KEY, () => endpoints.kb.today.overview());
  const { data, status, error, isFetching, reload } = overview;
  const [session, setSession] = useState<MicroSession | null>(null);
  const [startingId, setStartingId] = useState<number | null>(null);
  const [showAllCaptured, setShowAllCaptured] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [dayNotice, setDayNotice] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);

  usePageActions(<Link className="ds-btn ds-btn-secondary ds-btn-md" to="/today?tab=focus">Start a focus session</Link>);

  // ── Phase 0 daily loop: plan / tick / review (the server computes everything; nothing is optimistic) ──
  const plan = useMutation(() => dayApi.plan(data?.date), { invalidate: [TODAY_KEY], error: 'Could not plan your day' });
  const review = useMutation(() => dayApi.review(data?.date), { invalidate: [TODAY_KEY], error: 'Could not review your day' });
  const toggle = useMutation((id: number) => dailyScheduleApi.toggle(id), { invalidate: [TODAY_KEY], error: 'Could not update this block' });

  const planDay = async () => {
    setDayNotice(null);
    const res = await plan.mutate();
    if (!res.ok) { setDayNotice(friendlyError(res.error)); return; }
    const skipped = res.data.unscheduled.length;
    setDayNotice(
      `Planned ${res.data.scheduled.length} block${res.data.scheduled.length === 1 ? '' : 's'}`
      + `${res.data.ai_used ? ' with AI' : ''}`
      + `${skipped ? ` · ${skipped} did not fit` : ''}.`,
    );
  };

  const reviewDay = async () => {
    setDayNotice(null);
    const res = await review.mutate();
    setDayNotice(res.ok ? (res.data.summary || 'Day reviewed.') : friendlyError(res.error));
  };

  const toggleBlock = async (id: number) => {
    setTogglingId(id);
    await toggle.mutate(id);
    setTogglingId(null);
  };

  const startSession = async (a: { topic_id: number; session_length_mins?: number }) => {
    setStartingId(a.topic_id);
    setSessionNotice(null);
    try {
      const res = await endpoints.kb.sessions.start(a.topic_id, a.session_length_mins);
      setSession(res.session);
      setSessionNotice('Micro-session started — pick a pomodoro or complete when done.');
    } catch (e) {
      setSessionNotice(e instanceof Error ? e.message : 'Could not start session');
    } finally {
      setStartingId(null);
    }
  };

  const completeSession = async (s: MicroSession) => {
    setSessionBusy(true);
    setSessionNotice(null);
    try {
      await endpoints.kb.sessions.complete(s.id);
      // Completing a micro-session moves XP + vault mastery, so re-read those exact sources
      // (character sheet, leaderboard, mastery) and report the new totals in the same banner.
      const [character, board, mastery] = await Promise.all([
        endpoints.characters.get(1).catch(() => null),
        endpoints.leaderboard.list(20).catch(() => null),
        endpoints.kb.mastery().catch(() => null),
      ]);
      const bits: string[] = [];
      if (character) bits.push(`Level ${character.level} · ${character.xp} XP`);
      if (mastery && mastery.topics_total > 0) bits.push(`vault mastery ${mastery.score_pct}%`);
      if (board?.me) bits.push(`rank ${board.me.rank}`);
      setSessionNotice(
        `Session completed — XP and mastery logged${bits.length ? ` (${bits.join(' · ')})` : ''}`,
      );
      // Close the running panel and refresh so today's focus stats reflect the completion.
      setSession(null);
      reload();
    } catch (e) {
      setSessionNotice(e instanceof Error ? e.message : 'Could not complete session');
    } finally {
      setSessionBusy(false);
    }
  };

  if (status === 'loading' && !data) {
    return (
      <div className="md-columns" role="status" aria-busy="true" aria-label="Building your day">
        <span className="ds-sr-only">Building your day…</span>
        <div className="md-col"><Skeleton height="9rem" /><Skeleton height="12rem" /></div>
        <div className="md-col"><Skeleton height="12rem" /><Skeleton height="9rem" /></div>
      </div>
    );
  }

  if (!data) {
    const text = loadError(error, 'Failed to load today');
    // The status text (e.g. "API 502") stays out of the visible copy and lives in the title attribute (P8-GD-A).
    return <ErrorState message={<span title={text.detail}>Could not load today: {text.text}</span>} onRetry={reload} retrying={isFetching} />;
  }

  const morning = data.morning;
  const evening = data.evening;
  const dayName = `${data.day_name}, ${new Date(data.date).toLocaleDateString()}`;
  const doneBlocks = morning.schedule.filter((s) => s.done).length;

  return (
    <div className="md-stack">
      <p className="md-body">
        {dayName} — plan in the morning, focus, then close the day. Everything below is live from your vault, schedule and study plan.
      </p>

      {error && (
        <p role="alert" className="md-inline-status is-error">
          Could not refresh today: {loadError(error, 'Failed to load today').text}
          <Button size="sm" variant="ghost" onClick={reload}>Retry</Button>
        </p>
      )}

      <div className="md-columns">
        <div className="md-col">
          {/* ── Morning review ── */}
          <section className="md-card" aria-label="Morning review">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">Morning review</h2>
                <p className="md-card-sub">What's due and what to study first</p>
              </div>
            </div>

            {data.carry_over && (
              <div className="md-callout is-info" data-testid="carry-over">
                Carried over: <strong>{data.carry_over}</strong>
              </div>
            )}

            <div className="md-label">Due reviews ({morning.reviews_due.length})</div>
            {morning.reviews_due.length === 0 ? (
              <p className="md-empty">Nothing due — revision queue is clear.</p>
            ) : (
              <ul className="md-list">
                {morning.reviews_due.map((r) => (
                  <li key={r.schedule_id} className="md-row">
                    <span className="md-row-main">{r.topic_name}</span>
                    <Badge tone="warning">due {r.due_date}</Badge>
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Next action</div>
            {morning.next_actions.length === 0 ? (
              <p className="md-empty">No study topics yet — import a syllabus or scan your vault.</p>
            ) : (
              <ul className="md-list">
                {morning.next_actions.map((a) => (
                  <Fragment key={a.topic_id}>
                    <li className="md-row">
                      <Link className="md-row-main" to={`/subjects/${a.subject_id ?? ''}`}>{a.topic_name}</Link>
                      <Badge tone="info" icon={false}>{a.session_length_mins}m</Badge>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid={`start-session-${a.topic_id}`}
                        disabled={startingId === a.topic_id || session?.topic_id === a.topic_id}
                        onClick={() => void startSession(a)}
                      >
                        {startingId === a.topic_id ? 'Starting…' : session?.topic_id === a.topic_id ? 'Running' : 'Start'}
                      </Button>
                    </li>
                    {/* P6-INT-2: the six-state label and its reason, under the topic it describes. */}
                    {a.state && (
                      <li className="md-row-detail" aria-hidden={false}>
                        <StateLabel state={a.state} reason={a.reason_text ?? a.reason} />
                      </li>
                    )}
                  </Fragment>
                ))}
              </ul>
            )}

            {sessionNotice && (
              <p className="md-note" role="status" data-testid="session-notice">{sessionNotice}</p>
            )}

            {session && (
              <div className="md-callout" data-testid="launched-session">
                <div className="md-callout-title">Session running</div>
                <div className="md-strong">{session.topic_name ?? 'Untitled session'}</div>
                <div className="md-body">
                  {session.practice_task ?? 'Focus on this topic.'} · {session.duration_mins ?? 25}m
                </div>
                <div className="md-item-actions">
                  <Link className="ds-btn ds-btn-primary ds-btn-sm" to="/today?tab=focus">Open focus timer</Link>
                  <Button size="sm" variant="secondary" disabled={sessionBusy} onClick={() => void completeSession(session)}>
                    Complete
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSession(null)}>Close</Button>
                </div>
              </div>
            )}

            <div className="md-label">Deadlines</div>
            {morning.deadlines.length === 0 ? (
              <p className="md-empty">No upcoming deadlines.</p>
            ) : (
              <ul className="md-list">
                {morning.deadlines.map((d) => (
                  <li key={`${d.kind}-${d.id}`} className="md-row">
                    <DeadlineIcon kind={d.kind} />
                    <span className="md-row-main">{d.title}</span>
                    <Badge tone="danger">{d.due_date ?? '—'}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ── Schedule today ── */}
          <section className="md-card" aria-label="Schedule today">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">Schedule today</h2>
                <p className="md-card-sub">
                  {morning.schedule.length > 0 ? `${doneBlocks} of ${morning.schedule.length} blocks done` : 'Your day blocks'}
                </p>
              </div>
              <div className="md-card-tools">
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="plan-day"
                  loading={plan.isPending}
                  disabled={isFetching && !plan.isPending}
                  onClick={() => void planDay()}
                >
                  {plan.isPending ? 'Planning…' : 'Plan my day'}
                </Button>
              </div>
            </div>
            {dayNotice && <p role="status" className="md-note">{dayNotice}</p>}
            {morning.schedule.length === 0 ? (
              <EmptyState
                compact
                title="No schedule blocks for today"
                description="Press “Plan my day” or add them on the Schedule page."
              />
            ) : (
              <ul className="md-list">
                {morning.schedule.map((s) => (
                  <li key={s.id} className={`md-row${s.done ? ' is-done' : ''}`}>
                    <Checkbox
                      label={<span className="ds-sr-only">{s.activity}</span>}
                      checked={s.done}
                      disabled={togglingId === s.id}
                      aria-label={`Mark “${s.activity}” as ${s.done ? 'not done' : 'done'}`}
                      data-testid={`toggle-${s.id}`}
                      onChange={() => void toggleBlock(s.id)}
                    />
                    <span className="md-time">{s.time_range}</span>
                    <span className="md-row-main">{s.activity}</span>
                    {s.locked && (
                      <span data-testid={`locked-${s.id}`} title="Locked: kept as it is when a plan is proposed"><Badge tone="info">Locked</Badge></span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Captured today ({morning.captured_documents.length})</div>
            {morning.captured_documents.length === 0 ? (
              <p className="md-empty">Nothing captured in the vault today yet.</p>
            ) : (
              <ul className="md-list">
                {(showAllCaptured ? morning.captured_documents : morning.captured_documents.slice(0, CAPTURED_PREVIEW)).map((d) => (
                  <li key={d.id}>
                    <Link className="md-row" to={`/knowledge-base?doc=${d.id}`}>
                      <span className="md-row-main">{d.title}</span>
                      {d.quality_score !== null && <Badge tone="info" icon={false}>{d.quality_score}/100</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {morning.captured_documents.length > CAPTURED_PREVIEW && (
              <div className="md-card-foot">
                <Button size="sm" variant="ghost" aria-expanded={showAllCaptured} onClick={() => setShowAllCaptured((v) => !v)}>
                  {showAllCaptured ? 'Show fewer' : `Show all ${morning.captured_documents.length}`}
                </Button>
              </div>
            )}
          </section>

          {/* ── Daily planning: propose, preview, accept or reject (P8-03) ── */}
          <DayPlanSection key={data.date} date={data.date} onApplied={reload} />

          {/* ── Evening close ── */}
          <section className="md-card" aria-label="Evening review">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">Evening review</h2>
                <p className="md-card-sub">Close the day</p>
              </div>
              <div className="md-card-tools">
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="review-day"
                  loading={review.isPending}
                  disabled={isFetching && !review.isPending}
                  onClick={() => void reviewDay()}
                >
                  {review.isPending ? 'Reviewing…' : 'Review my day'}
                </Button>
              </div>
            </div>

            <div className="md-stat"><span>Focus time</span><strong>{evening.focus_minutes ?? 0} min</strong></div>
            <div className="md-stat"><span>Pomodoros</span><strong>{evening.pomodoros.length}</strong></div>
            <div className="md-stat"><span>Notes captured</span><strong>{data.captured_today_count ?? 0}</strong></div>

            <div className="md-label">Pomodoros</div>
            {evening.pomodoros.length === 0 ? (
              <p className="md-empty">No pomodoros today — run one from the Focus timer tab.</p>
            ) : (
              <ul className="md-list">
                {evening.pomodoros.map((p) => (
                  <li key={p.id} className="md-row">
                    <Badge tone={p.completed ? 'success' : 'warning'}>{p.completed ? 'done' : 'running'}</Badge>
                    <span className="md-row-main">{p.task_description ?? `Pomodoro ${p.duration_minutes ?? 25}m`}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Journal</div>
            {evening.journal.length === 0 ? (
              <p className="md-empty">No journal entry for today.</p>
            ) : (
              <ul className="md-list">
                {evening.journal.map((j) => (
                  <li key={j.id} className="md-row">
                    <span className="md-row-main">{j.content}</span>
                    {j.mood && <Badge tone="neutral" icon={false}>{j.mood}</Badge>}
                  </li>
                ))}
              </ul>
            )}

            {data.review && (
              <div className="md-callout" data-testid="day-review">
                <div>{data.review.summary}</div>
                {data.review.next_focus && <div className="md-meta">Next focus: {data.review.next_focus}</div>}
              </div>
            )}
          </section>

          {/* ── Learning progress, weak topics and contextual insights (P8-05, P8-06) ── */}
          <LearningProgressSection next={morning.next_actions} />
          <InsightsSection />
        </div>

        <div className="md-col">
          {/* ── Today's priorities and academic risk (P8-08) ── */}
          <PrioritiesSection />
          <RiskSection />

          {/* ── Daily loop (P6-INT-4): renders nothing on an older backend ── */}
          <DailyLoopSections
            data={data}
            excludeDueTopicIds={morning.reviews_due.map((r) => r.topic_id)}
          />

          <LearningJournalCard today={data.date} />
        </div>
      </div>

      <div className="md-card-foot">
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/today?tab=focus">Start a pomodoro</Link>
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/practice?tab=review">Review queue</Link>
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/today?tab=week">Weekly review</Link>
      </div>
    </div>
  );
};
