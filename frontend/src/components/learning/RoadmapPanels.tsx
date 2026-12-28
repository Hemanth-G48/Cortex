import type { CSSProperties } from 'react';
import { Badge, Checkbox } from '../../design/ui';
import type { LearningPlanDetail, LearningTask, LearningTopic } from '../../services/api';
import { DIFFICULTY_TONE, TOPIC_STATUS } from './helpers';
import { CrawlBadge } from './SourceStructure';

export const ProgressCard = ({ plan }: { plan: LearningPlanDetail }) => (
  <section className="lp-card" aria-labelledby="lp-progress-title">
    <div className="lp-card-head">
      <h2 id="lp-progress-title" className="lp-card-title">Progress</h2>
      <span className="lp-small">{plan.stats.done_tasks} / {plan.stats.total_tasks} tasks · {plan.stats.progress_percent}%</span>
    </div>
    <div className="lp-bar" role="progressbar" aria-label="Plan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={plan.stats.progress_percent}>
      <span style={{ '--lp-w': `${plan.stats.progress_percent}%` } as CSSProperties} />
    </div>
    {plan.next_task && (
      <p className="lp-next">
        <strong>Next:</strong> {plan.next_task.title}
        {plan.next_task.resource_url && <> — <a className="lp-link" href={plan.next_task.resource_url} target="_blank" rel="noreferrer">{plan.next_task.resource_title ?? 'open'}</a></>}
      </p>
    )}
    {plan.next_task === null && plan.stats.total_tasks > 0 && <p className="lp-done">All tasks complete. You've reached your goal.</p>}
  </section>
);

const TaskRow = ({ t, busy, onToggle }: { t: LearningTask; busy: boolean; onToggle: (t: LearningTask) => void }) => (
  <li className={`lp-task${t.done ? ' is-done' : ''}`}>
    <Checkbox checked={t.done} disabled={busy} onChange={() => onToggle(t)} label={<span className="ds-sr-only">Mark {t.title}</span>} />
    <span className="lp-task-title">{t.title}</span>
    {t.source_crawled
      ? <span title="Resource fetched and verified"><Badge tone="success">CRAWLED</Badge></span>
      : <span title="Real resource from the site; not fetched (see Source Structure)"><Badge tone="warning">SOURCE</Badge></span>}
    {t.difficulty && <Badge tone={DIFFICULTY_TONE[t.difficulty] ?? 'info'} icon={false}>{t.difficulty}</Badge>}
    {t.resource_url && <a className="lp-link" href={t.resource_url} target="_blank" rel="noreferrer" title={t.resource_title ?? t.resource_url}>Open resource</a>}
  </li>
);

/** Layer 2: the personalised roadmap, organised into phases. Check tasks off as you go. */
export const RoadmapCard = ({ plan, busyTaskId, onToggle }: { plan: LearningPlanDetail; busyTaskId: number | null; onToggle: (t: LearningTask) => void }) => (
  <section className="lp-card" aria-labelledby="lp-roadmap-title">
    <h2 id="lp-roadmap-title" className="lp-card-title">Personalized Roadmap</h2>
    <p className="lp-card-sub">Layer 2: AI organises the real resources above. Check tasks off as you go.</p>
    {plan.stats.truncated && (
      <p className="lp-notice is-warning" role="status">
        <span className="lp-notice-body">
          This plan has more tasks than can be tracked at once. The roadmap was capped at {plan.stats.total_tasks} checkable
          tasks, but every discovered resource remains listed in <strong>Source Structure</strong> above.
        </span>
      </p>
    )}
    {plan.phases.length === 0 && <p className="lp-empty">No phases generated.</p>}
    {plan.phases.map((phase) => {
      const phaseTasks = plan.tasks.filter((t) => t.phase === phase.phase);
      const done = phaseTasks.filter((t) => t.done).length;
      return (
        <div key={phase.phase} className="lp-phase">
          <div className="lp-phase-head">
            <Badge tone="primary" icon={false}>P{phase.phase}</Badge>
            <h3 className="lp-phase-title">{phase.title}</h3>
            {phaseTasks.length > 0 && <span className="lp-hint">{done}/{phaseTasks.length}</span>}
          </div>
          {phaseTasks.length === 0 ? <p className="lp-empty">No tasks in this phase.</p> : (
            <ul className="lp-tasks">{phaseTasks.map((t) => <TaskRow key={t.id} t={t} busy={busyTaskId === t.id} onToggle={onToggle} />)}</ul>
          )}
        </div>
      );
    })}
  </section>
);

const TopicRow = ({ t }: { t: LearningTopic }) => {
  const st = TOPIC_STATUS[t.status] ?? TOPIC_STATUS.unknown;
  return (
    <li className="lp-task">
      <Badge tone={st.tone}>{st.label}</Badge>
      <span className="lp-task-title">{t.name}</span>
      {t.difficulty && <Badge tone={DIFFICULTY_TONE[t.difficulty] ?? 'info'} icon={false}>{t.difficulty}</Badge>}
      {t.est_time && <Badge tone="primary" icon={false}>{t.est_time}</Badge>}
    </li>
  );
};

export const SideCards = ({ plan }: { plan: LearningPlanDetail }) => (
  <div className="lp-stack">
    <section className="lp-card" aria-labelledby="lp-topics-title">
      <h2 id="lp-topics-title" className="lp-card-title">Topics to learn ({plan.topics.length})</h2>
      <p className="lp-card-sub">Derived from the discovered resources, adapted to your knowledge</p>
      {plan.topics.length === 0 ? <p className="lp-empty">No topics extracted.</p> : <ul className="lp-tasks">{plan.topics.map((t) => <TopicRow key={t.name} t={t} />)}</ul>}
    </section>

    {plan.dependencies.length > 0 && (
      <section className="lp-card" aria-labelledby="lp-deps-title">
        <h2 id="lp-deps-title" className="lp-card-title">Prerequisite order</h2>
        <p className="lp-card-sub">AI-inferred recommendations, never presented as official</p>
        <ul className="lp-list">
          {plan.dependencies.map((d, i) => (
            <li key={i} className="lp-dep">
              <span>{d.from}</span>
              <span className="lp-dep-arrow" aria-label="then">→</span>
              <span className="lp-grow">{d.to}</span>
              <span title={d.note ?? undefined}><Badge tone={d.source === 'platform' ? 'success' : 'warning'}>{d.source === 'platform' ? 'official' : 'recommended'}</Badge></span>
            </li>
          ))}
        </ul>
      </section>
    )}

    <section className="lp-card" aria-labelledby="lp-res-title">
      <h2 id="lp-res-title" className="lp-card-title">Resources ({plan.resources.length})</h2>
      <p className="lp-card-sub">All extracted from the platform, each with its crawl status</p>
      {plan.resources.length === 0 ? <p className="lp-empty">No resources.</p> : (
        <ul className="lp-list">
          {plan.resources.map((r, i) => (
            <li key={i} className="lp-res">
              <div className="lp-row">
                {r.url ? <a className="lp-link lp-res-title" href={r.url} target="_blank" rel="noreferrer">{r.title || r.url}</a> : <span className="lp-res-title">{r.title}</span>}
                <Badge tone="info" icon={false}>{r.type}</Badge>
                {r.difficulty && <Badge tone={DIFFICULTY_TONE[r.difficulty] ?? 'info'} icon={false}>{r.difficulty}</Badge>}
                <CrawlBadge status={r.crawl_status} />
              </div>
              {(r.topics ?? []).length > 0 && (
                <div className="lp-chips">
                  {(r.topics ?? []).slice(0, 8).map((t) => <Badge key={t} tone="neutral" variant="outline" icon={false}>{t}</Badge>)}
                  {(r.topics ?? []).length > 8 && <span className="lp-hint">+{(r.topics ?? []).length - 8}</span>}
                </div>
              )}
              {(r.prerequisites ?? []).length > 0 && <span className="lp-hint">Prereqs: {(r.prerequisites ?? []).join(', ')}</span>}
              {r.estimated_time && <span className="lp-hint">Estimated time: {r.estimated_time}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  </div>
);
