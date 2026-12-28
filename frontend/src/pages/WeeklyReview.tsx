import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LearningAnalyticsPanel } from '../components/shared/LearningAnalyticsPanel';
import { stateLabel } from '../components/shared/mastery/stateLabels';
import { friendlyError, loadError } from '../components/dashboard/dashUtils';
import { endpoints } from '../services/api';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { Badge, Button, ErrorState, Skeleton } from '../design/ui';
import '../components/dashboard/dash.css';

const WEEK_KEY = ['weekly-review'] as const;

function renderMarkdownish(text: string) {
  // Minimal renderer for the reflection markdown (headings + bullets).
  return text.split('\n').map((line, i) => {
    if (line.startsWith('# ')) return <h3 key={i} className="md-prose-h">{line.slice(2)}</h3>;
    if (line.startsWith('## ')) return <div key={i} className="md-label">{line.slice(3).toUpperCase()}</div>;
    if (line.startsWith('- ')) return <div key={i} className="md-body">• {line.slice(2)}</div>;
    if (!line.trim()) return <div key={i} className="md-prose-gap" />;
    return <div key={i} className="md-body">{line}</div>;
  });
}

export const WeeklyReview = () => {
  const week = useRequest(WEEK_KEY, () => endpoints.kb.weeklyReview.overview());
  const { data, status, error, isFetching, reload } = week;
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  // Writes: the server computes the reflection and the reset; nothing is optimistic. The inline notice is
  // the live-region result; a failure also toasts (useMutation) with the server's message and a Retry.
  const reflect = useMutation((regenerate: boolean) => endpoints.kb.weeklyReview.generateReflection(regenerate), {
    invalidate: [WEEK_KEY], error: 'Could not generate the reflection',
    success: (_r, regenerate) => (regenerate ? 'Reflection regenerated' : 'Reflection generated'),
  });
  const confirm = useMutation((g: { title: string; subject_id: number }) => endpoints.kb.weeklyReview.confirmGoal(g), {
    invalidate: [WEEK_KEY, ['goals']], error: 'Could not confirm the goal',
    success: (_r, g) => `Goal “${g.title}” confirmed`,
  });
  const reset = useMutation(() => endpoints.weeklyReset.run(), { invalidate: [WEEK_KEY], error: 'Could not run the weekly reset', success: (r) => r.message || 'Weekly reset done' });

  const generate = async (regenerate: boolean) => {
    setNotice(null);
    const res = await reflect.mutate(regenerate);
    setNotice(res.ok
      ? { text: regenerate ? 'Reflection regenerated ✓' : 'Reflection generated ✓', error: false }
      : { text: friendlyError(res.error), error: true });
  };

  const confirmGoal = async (title: string, subjectId: number) => {
    setNotice(null);
    const res = await confirm.mutate({ title, subject_id: subjectId });
    setNotice(res.ok ? { text: `Goal “${title}” confirmed ✓`, error: false } : { text: friendlyError(res.error), error: true });
  };

  const runWeeklyReset = async () => {
    setNotice(null);
    const res = await reset.mutate();
    setNotice(res.ok ? { text: res.data.message, error: false } : { text: friendlyError(res.error), error: true });
  };

  if (status === 'loading' && !data) {
    return (
      <div role="status" aria-busy="true" aria-label="Preparing your weekly review" className="md-stack">
        <span className="ds-sr-only">Preparing your weekly review…</span>
        <Skeleton height="6rem" /><Skeleton height="12rem" />
      </div>
    );
  }

  if (!data) {
    return (
      <ErrorState
        title="Could not load your weekly review"
        message={loadError(error, 'Try again.').text}
        onRetry={reload}
        retrying={isFetching}
      />
    );
  }

  const activity = data.activity;
  const reflection = data.reflection;
  const insights = reflection?.insights;

  return (
    <div className="md-stack">
      <p className="md-body">
        {data.week_label ?? ''} — a guided end-of-week ritual: review what you did, reflect on how it went, then plan next week.
      </p>
      {/* P6-INT-3: learning analytics with definitions on hover and focus. */}
      <LearningAnalyticsPanel />

      {notice && (
        <p className={`md-inline-status${notice.error ? ' is-error' : ''}`} role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}

      <div className="md-columns">
        <div className="md-col">
          {/* ── 1. Week at a glance ── */}
          <section className="md-card" aria-label="This week">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">1 · This week</h2>
                <p className="md-card-sub">What you did</p>
              </div>
            </div>
            <div className="md-stat"><span>Notes captured</span><strong>{activity?.captures_count ?? 0}</strong></div>
            <div className="md-stat"><span>Sessions completed</span><strong>{activity?.sessions_done ?? 0}</strong></div>
            <div className="md-stat"><span>Focus minutes</span><strong>{activity?.focus_minutes ?? 0}</strong></div>
            <div className="md-stat"><span>Pomodoros</span><strong>{activity?.pomodoro_count ?? 0}</strong></div>
            <div className="md-stat"><span>Learning events</span><strong>{activity?.learning_events ?? 0}</strong></div>

            <div className="md-label">Captures</div>
            {activity?.captures.length === 0 ? (
              <p className="md-empty">No notes captured this week.</p>
            ) : (
              <ul className="md-list">
                {activity?.captures.slice(0, 8).map((c) => (
                  <li key={c.id}>
                    <Link className="md-row" to={`/knowledge-base?doc=${c.id}`}>
                      <span className="md-row-main">{c.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ── 2. Reflection ── */}
          <section className="md-card" aria-label="Reflection">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">2 · Reflection</h2>
                <p className="md-card-sub">Generated from your learning events</p>
              </div>
              <div className="md-card-tools">
                <Button size="sm" variant="primary" loading={reflect.isPending} onClick={() => void generate(Boolean(reflection))}>
                  {reflect.isPending ? 'Generating…' : reflection ? 'Regenerate' : 'Generate reflection'}
                </Button>
              </div>
            </div>

            {!reflection && <p className="md-empty">No reflection yet — generate one from this week's learning events.</p>}

            {reflection && (
              <div>
                {insights && !reflection.content && (
                  <div>
                    {(insights.worked ?? []).length > 0 && (
                      <>
                        <div className="md-label">Worked</div>
                        {insights.worked.map((w) => <div key={w} className="md-body">• {w}</div>)}
                      </>
                    )}
                    {(insights.struggled ?? []).length > 0 && (
                      <>
                        <div className="md-label">Struggled</div>
                        {insights.struggled.map((s) => <div key={s} className="md-body">• {s}</div>)}
                      </>
                    )}
                  </div>
                )}
                <div className="md-label">Full reflection</div>
                <div>{renderMarkdownish(reflection.content ?? '')}</div>
              </div>
            )}
          </section>
        </div>

        <div className="md-col">
          {/* ── 3. Goals & next week ── */}
          <section className="md-card" aria-label="Goals and next week">
            <div className="md-card-head">
              <div>
                <h2 className="md-card-title">3 · Goals &amp; next week</h2>
                <p className="md-card-sub">Auto-proposed from your subjects</p>
              </div>
            </div>

            {data.derived_goals.length === 0 ? (
              <p className="md-empty">No new term goals to propose — all active subjects already have one.</p>
            ) : (
              <ul className="md-list">
                {data.derived_goals.map((g) => (
                  <li key={g.subject_id} className="md-row">
                    <span className="md-row-main">{g.title}</span>
                    <Button size="sm" variant="primary" disabled={confirm.isPending} onClick={() => void confirmGoal(g.title, g.subject_id)}>
                      Confirm
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Active goals ({data.goals.length})</div>
            {data.goals.length === 0 ? (
              <p className="md-empty">No goals yet.</p>
            ) : (
              <ul className="md-list">
                {data.goals.map((g) => (
                  <li key={g.id} className="md-row">
                    <span className="md-row-main">{g.title}</span>
                    <Badge tone="info" icon={false}>{g.progress_percentage}%</Badge>
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Weak topics</div>
            {data.weak_topics.length === 0 ? (
              <p className="md-empty">No weak or unassessed topics — nice work.</p>
            ) : (
              <ul className="md-list">
                {data.weak_topics.map((w) => (
                  <li key={w.topic_id}>
                    <Link className="md-row" to={`/subjects/${w.subject_id ?? ''}`}>
                      <span className="md-row-main">{w.topic_name}</span>
                      <Badge tone="danger">{stateLabel(w.state ?? w.classification) ?? w.classification}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            <div className="md-label">Weekly quests</div>
            {/* Wires the existing POST /weekly-reset (default applied by the orchestrator, owner not yet decided: D-P7-14). */}
            <div className="md-card-foot">
              <Button size="sm" variant="secondary" loading={reset.isPending} onClick={() => void runWeeklyReset()}>Run weekly reset</Button>
            </div>
            {data.weekly_quests.length === 0 ? (
              <p className="md-empty">No weekly quests — run the weekly reset to create them.</p>
            ) : (
              <ul className="md-list">
                {data.weekly_quests.map((q) => (
                  <li key={q.id} className="md-row">
                    <span className="md-row-main">{q.title}</span>
                    <Badge tone="success" icon={false}>{q.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      <div className="md-card-foot">
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/today">Back to Today</Link>
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/goals">Goals</Link>
        <Link className="ds-btn ds-btn-ghost ds-btn-sm" to="/analytics">Analytics</Link>
      </div>
    </div>
  );
};
