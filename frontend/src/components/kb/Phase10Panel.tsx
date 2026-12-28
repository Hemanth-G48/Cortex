import { useState } from 'react';
import { Badge, Button, EmptyState, Field, Input, Select, TabPanel, Tabs, type Tone } from '../../design/ui';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints, type IntelRecommendationItem, type KbAgentRun } from '../../services/api';
import { useRecommendations } from '../../hooks/useIntel';
import './secondBrain.css';

type Tab = 'agents' | 'recommend' | 'memory' | 'reflect' | 'forecast' | 'observe';

const DOMAIN_TONE: Record<string, Tone> = { study: 'primary', revisit: 'info', read: 'success', practice: 'warning' };

const TABS: { id: Tab; label: string }[] = [
  { id: 'recommend', label: 'Recommend' },
  { id: 'agents', label: 'Agents' },
  { id: 'memory', label: 'Memory' },
  { id: 'reflect', label: 'Reflect' },
  { id: 'forecast', label: 'Forecast' },
  { id: 'observe', label: 'Observability' },
];

const fmt = (n: number | null | undefined, digits = 1) => (n == null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: digits }));

/** Agents, recommendations, long-term memory, reflection, forecasting and observability for the Second Brain. */
export const Phase10Panel = ({ onFlash }: { onFlash?: (message: string, tone?: 'success' | 'error' | 'info') => void }) => {
  const [tab, setTab] = useState<Tab>('recommend');
  return (
    <div className="sb-panel">
      <Tabs label="Intelligence sections" items={TABS} value={tab} onChange={(id) => setTab(id as Tab)}>
        <TabPanel id="recommend" className="sb-tabpanel"><RecommendTab onFlash={onFlash} /></TabPanel>
        <TabPanel id="agents" className="sb-tabpanel"><AgentsTab /></TabPanel>
        <TabPanel id="memory" className="sb-tabpanel"><MemoryTab /></TabPanel>
        <TabPanel id="reflect" className="sb-tabpanel"><ReflectTab /></TabPanel>
        <TabPanel id="forecast" className="sb-tabpanel"><ForecastTab /></TabPanel>
        <TabPanel id="observe" className="sb-tabpanel"><ObserveTab /></TabPanel>
      </Tabs>
    </div>
  );
};

/* Agents ------------------------------------------------------------- */
function AgentsTab() {
  const [request, setRequest] = useState('');
  const [run, setRun] = useState<KbAgentRun | null>(null);
  const history = useRequest(['kb', 'intel', 'agent-runs'], () => endpoints.kb.agents.runs().then((r) => r.items ?? []));
  const agent = useMutation((text: string) => endpoints.kb.agents.run(text), {
    invalidate: [['kb', 'intel', 'agent-runs']],
    success: (res) => `Agent run #${res.run_id ?? res.id} finished: ${res.status}`,
    error: 'Agent run failed',
  });
  const { mutate } = agent;

  const submit = async () => {
    if (!request.trim() || agent.isPending) return;
    const r = await mutate(request.trim());
    if (r.ok) setRun(r.data);
  };

  return (
    <div className="sb-stack-tight">
      <form className="sb-row" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="sb-grow">
          <Field label="What should the agents do?" hideLabel>
            <Input placeholder="e.g. prepare me for Thursday's exam using my weakest topics" value={request} onChange={(e) => setRequest(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" variant="primary" loading={agent.isPending} disabled={!request.trim()}>{agent.isPending ? 'Orchestrating…' : 'Run'}</Button>
      </form>

      {run && (
        <div className="sb-stack-tight" aria-live="polite">
          <div className="sb-row">
            <Badge tone={run.status === 'failed' ? 'danger' : 'success'}>{run.status ?? 'done'}</Badge>
            <span className="sb-meta">{fmt(run.latency_ms, 0)} ms · ${fmt(run.cost_estimate, 5)}</span>
          </div>
          {(run.plan ?? []).length > 0 && (
            <ol className="sb-chip-row">
              {(run.plan ?? []).map((p, i) => <li key={i}><Badge tone="primary" icon={false}>{`${i + 1}. ${p.agent}`}</Badge></li>)}
            </ol>
          )}
          {run.result && <pre tabIndex={0} className="sb-pre">{run.result}</pre>}
        </div>
      )}

      <h4 className="ds-title-card">Recent runs</h4>
      <PageState request={history} what="agent runs" empty={{ title: 'No agent runs yet', description: 'Describe a goal above and press Run.' }}>
        {(rows) => (
          <ul className="sb-list">
            {rows.slice(0, 5).map((r) => (
              <li key={r.id ?? r.run_id}>
                <button type="button" className="sb-note-item" onClick={() => setRun(r)}>#{r.id ?? r.run_id} · {r.request} · {r.status}</button>
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </div>
  );
}

/* Recommendations ---------------------------------------------------- */
function RecommendTab({ onFlash }: { onFlash?: (message: string, tone?: 'success' | 'error' | 'info') => void }) {
  // Same list as Today and NextUpCard (R5): one source, useRecommendations.
  const rec = useRecommendations(10);
  const items = rec.data ?? [];
  const accept = useMutation((item: IntelRecommendationItem) => endpoints.kb.recommendations.feedback(item.id, 'accept'), {
    success: (_r, item) => `Accepted “${item.title}”`,
    error: 'Feedback failed',
  });
  const { mutate: acceptMutate } = accept;
  const { reload } = rec;

  const onAccept = async (item: IntelRecommendationItem) => {
    if ((await acceptMutate(item)).ok) reload();
  };
  const onDismiss = (item: IntelRecommendationItem) => void rec.dismiss(item).then(() => onFlash?.(`Dismissed “${item.title}”`, 'info'));

  if (rec.status === 'loading' && items.length === 0) return <p className="sb-hint" role="status">Loading recommendations…</p>;
  if (rec.status === 'error' && items.length === 0) {
    return <p className="sb-error-text" role="alert">Could not load recommendations. <Button size="sm" variant="ghost" onClick={rec.reload}>Retry</Button></p>;
  }
  if (items.length === 0) {
    return <EmptyState title="No recommendations yet" description="Add topics and study activity to unlock a cross-domain feed." />;
  }

  return (
    <div className="sb-stack-tight">
      {rec.actionError && <p role="alert" className="sb-error-text">{rec.actionError}</p>}
      <ul className="sb-list">
        {items.map((item) => (
          <li key={item.id} className="sb-item">
            <div className="sb-item-main">
              <strong>{item.title}</strong>
              <span className="sb-meta">{item.reason_text}</span>
            </div>
            <Badge tone={DOMAIN_TONE[item.domain] ?? 'neutral'} icon={false}>{`${item.domain} · ${Math.round(item.priority * 100)}%`}</Badge>
            <div className="sb-item-actions">
              <Button size="sm" variant="primary" onClick={() => void onAccept(item)}>Accept</Button>
              <Button size="sm" variant="ghost" aria-label={`Dismiss ${item.title}`} onClick={() => onDismiss(item)}>Dismiss</Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* Memory ------------------------------------------------------------- */
function MemoryTab() {
  const timeline = useRequest(['kb', 'intel', 'memory'], () => endpoints.kb.memory.timeline(50));
  const consolidate = useMutation(() => endpoints.kb.memory.consolidate(), {
    invalidate: [['kb', 'intel', 'memory']],
    success: (res) => `Consolidated ${res.episodes} episode(s) into ${res.facts} durable fact(s)`,
    error: 'Consolidation failed',
  });

  return (
    <PageState request={timeline} isEmpty={() => false} what="memory">
      {(t) => (
        <div className="sb-stack-tight">
          <div className="sb-row">
            <span className="sb-meta">{t.durable_facts.length} durable fact(s) · {t.total} episodes</span>
            <Button size="sm" loading={consolidate.isPending} onClick={() => void consolidate.mutate()}>{consolidate.isPending ? 'Consolidating…' : 'Run weekly consolidation'}</Button>
          </div>
          {t.durable_facts.length > 0 && (
            <ul className="sb-chip-row">
              {t.durable_facts.map((f) => <li key={f.concept}><Badge tone="success" icon={false}>{`${f.concept} · ${fmt(f.strength)}`}</Badge></li>)}
            </ul>
          )}
          {t.episodes.length === 0 ? (
            <p className="sb-hint">No episodes yet. Study activity journals itself here.</p>
          ) : (
            <div className="sb-scroll" tabIndex={0} role="group" aria-label="Memory episodes">
              {t.episodes.map((e) => (
                <div key={e.id} className="sb-chunk"><strong>{e.event_type}</strong><span className="sb-secondary">{e.summary}</span></div>
              ))}
            </div>
          )}
        </div>
      )}
    </PageState>
  );
}

/* Reflection and goals ---------------------------------------------- */
function ReflectTab() {
  const data = useRequest(['kb', 'intel', 'reflect'], async () => {
    const [r, g, d] = await Promise.all([endpoints.kb.reflections.list(), endpoints.kb.reflections.goals(), endpoints.kb.reflections.derivedGoals()]);
    return { reflection: r.items[0] ?? null, goals: g.items ?? [], derived: d.items ?? [] };
  });
  const keys = { invalidate: [['kb', 'intel', 'reflect']] };
  const generate = useMutation(() => endpoints.kb.reflections.generate(), {
    ...keys,
    success: (r) => (r.pushed ? 'Weekly reflection generated and notified' : 'Reflection ready (already notified)'),
    error: 'Reflection failed',
  });
  const adjust = useMutation(() => endpoints.kb.reflections.adjust(), { success: (r) => `Plan adjustments applied: ${r.count}`, error: 'Adjust failed' });
  const goal = useMutation((d: Parameters<typeof endpoints.kb.reflections.confirmGoal>[0]) => endpoints.kb.reflections.confirmGoal(d), {
    ...keys,
    success: (_r, d) => `Goal “${d.title}” created`,
    error: 'Goal failed',
  });
  const busy = generate.isPending || adjust.isPending || goal.isPending;

  return (
    <div className="sb-stack-tight">
      <div className="sb-row">
        <Button size="sm" variant="primary" loading={generate.isPending} disabled={busy} onClick={() => void generate.mutate()}>{generate.isPending ? 'Generating…' : 'Generate weekly reflection'}</Button>
        <Button size="sm" loading={adjust.isPending} disabled={busy} onClick={() => void adjust.mutate()}>{adjust.isPending ? 'Adapting…' : 'Apply plan adjustments'}</Button>
      </div>
      <PageState request={data} isEmpty={() => false} what="reflections and goals">
        {({ reflection, goals, derived }) => (
          <>
            {reflection ? <pre tabIndex={0} className="sb-pre">{reflection.content}</pre> : <p className="sb-hint">No reflection yet. Generate one to see this week’s summary.</p>}
            {derived.length > 0 && (
              <>
                <h4 className="ds-title-card">Proposed goals (review)</h4>
                <ul className="sb-list">
                  {derived.map((d) => (
                    <li key={d.subject_id} className="sb-edge">
                      <span className="sb-grow">{d.title} ({d.quarter} {d.year})</span>
                      <Button size="sm" variant="primary" disabled={busy} aria-label={`Confirm goal ${d.title}`} onClick={() => void goal.mutate(d)}>Confirm</Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {goals.length > 0 && (
              <>
                <h4 className="ds-title-card">Goals</h4>
                <ul className="sb-list">
                  {goals.map((g) => (
                    <li key={g.id} className="sb-edge">
                      <span className="sb-grow">{g.title}</span>
                      <progress className="sb-progress sb-progress-fixed" max={100} value={g.progress_percentage} aria-label={`Progress for ${g.title}`} />
                      <span className="sb-meta sb-num">{fmt(g.progress_percentage, 0)}%</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </PageState>
    </div>
  );
}

/* Forecast ----------------------------------------------------------- */
const CHART_W = 288;
const chartX = (i: number, n: number) => 16 + (i / Math.max(1, n - 1)) * CHART_W;
const chartY = (v: number, max: number) => 78 - (v / max) * 62;

function ForecastTab() {
  const subjects = useRequest(['kb', 'intel', 'forecast-subjects'], async () => {
    const res = await endpoints.subjects.list();
    return (res.items ?? [])
      .filter((p) => p.curriculum_subject_id)
      .map((p) => ({ id: p.curriculum_subject_id as number, name: p.parsed?.title ?? `Subject ${p.curriculum_subject_id}` }));
  });
  const [picked, setPicked] = useState<number | null>(null);
  const selected = picked ?? subjects.data?.[0]?.id ?? null;
  const forecast = useRequest(['kb', 'intel', 'forecast', selected], () => endpoints.kb.forecast.get(selected as number), { enabled: selected != null });
  const scan = useMutation(() => endpoints.kb.forecast.scan(), {
    success: (r) => `Forecast scan: ${r.processed} subject(s), ${r.at_risk} at risk, ${r.alerted} alert(s) fired`,
    error: 'Scan failed',
  });

  return (
    <PageState request={subjects} what="subjects" empty={{ title: 'No subjects yet', description: 'Add a subject in Courses to get a readiness forecast.' }}>
      {(list) => (
        <div className="sb-stack-tight">
          <div className="sb-row">
            <Field label="Subject" hideLabel>
              <Select value={selected ?? ''} onChange={(e) => setPicked(Number(e.target.value))}>
                {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            <Button size="sm" loading={scan.isPending} onClick={() => void scan.mutate()}>{scan.isPending ? 'Scanning…' : 'Run at-risk scan'}</Button>
          </div>
          <PageState request={forecast} isEmpty={() => false} what="forecast">
            {(f) => {
              const max = Math.max(0.1, ...f.points.map((p) => p.value), f.forecast ?? 0);
              return (
                <div className="sb-stack-tight">
                  <div className="sb-row">
                    <span>Readiness <strong>{fmt(f.readiness * 100, 0)}%</strong> · forecast {fmt(f.forecast, 2)}</span>
                    {f.exam_days_until != null && <span className="sb-meta">exam in {f.exam_days_until} day(s)</span>}
                    <Badge tone={f.at_risk ? 'danger' : 'success'}>{f.at_risk ? 'At risk' : 'On track'}</Badge>
                  </div>
                  {f.points.length > 0 ? (
                    <svg viewBox="0 0 320 90" className="sb-forecast" role="img" aria-label={`Readiness trajectory with ${f.points.length} points and a forecast of ${fmt(f.forecast, 2)}`}>
                      {f.points.slice(1).map((p, i) => (
                        <line key={`l-${p.date}`} className="sb-forecast-line" x1={chartX(i, f.points.length)} y1={chartY(f.points[i].value, max)} x2={chartX(i + 1, f.points.length)} y2={chartY(p.value, max)} />
                      ))}
                      {f.points.map((p, i) => <circle key={p.date} className="sb-forecast-dot" cx={chartX(i, f.points.length)} cy={chartY(p.value, max)} r={2.5} />)}
                      <line className={f.at_risk ? 'sb-forecast-target is-risk' : 'sb-forecast-target'} x1={16} x2={304} y1={chartY(f.forecast, max)} y2={chartY(f.forecast, max)} />
                    </svg>
                  ) : (
                    <p className="sb-hint">No trajectory yet. Log study sessions and quiz attempts to build one.</p>
                  )}
                </div>
              );
            }}
          </PageState>
        </div>
      )}
    </PageState>
  );
}

/* Observability ------------------------------------------------------ */
function ObserveTab() {
  const dash = useRequest(['kb', 'intel', 'observability'], () => endpoints.kb.observability.dashboard());
  return (
    <PageState request={dash} isEmpty={(p) => p.total === 0} what="observability" empty={{ title: 'No AI interactions recorded yet', description: 'Usage, cost and latency appear after the first AI request.' }}>
      {(p) => (
        <div className="sb-stack-tight">
          <div className="sb-intel-grid">
            <Metric label="Interactions" value={String(p.total)} />
            <Metric label="Est. cost" value={`$${fmt(p.cost_estimate, 5)}`} />
            <Metric label="p95 latency" value={`${fmt(p.p95_latency_ms, 0)} ms`} />
            <Metric label="Feedback (up / down)" value={`${p.feedback.positive} / ${p.feedback.negative}`} />
            <Metric label="Faithfulness" value={p.avg_faithfulness == null ? '—' : `${fmt(p.avg_faithfulness * 100, 0)}%`} />
            <Metric label="Tokens" value={String(p.tokens)} />
          </div>
          <ul className="sb-list">
            {Object.entries(p.by_feature ?? {}).map(([feature, f]) => (
              <li key={feature} className="sb-edge">
                <span className="sb-feature">{feature}</span>
                <progress className="sb-progress" max={100} value={Math.min(100, (f.count / p.total) * 100)} aria-label={`Share of interactions for ${feature}`} />
                <span className="sb-meta sb-num">{f.count} · {fmt(f.avg_latency_ms, 0)} ms · fb {fmt(f.feedback)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </PageState>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="sb-metric">
      <span className="sb-meta">{label}</span>
      <span className="sb-metric-value">{value}</span>
    </div>
  );
}
