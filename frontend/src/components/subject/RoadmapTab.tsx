import { useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Badge, Button, DateInput, Field, Input, Skeleton } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { KbAdaptation, SubjectProfile } from '../../services/api';
import '../curriculum/curriculum.css';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Versioned week-by-week plan. Read-only list: roadmap progress has no topic state yet (D-P7-13). */
export function RoadmapTab({ profile }: { profile: SubjectProfile }) {
  const roadmap = useRequest(['subjects', 'roadmap', profile.id], () => endpoints.subjects.roadmap.get(profile.id));
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [deadline, setDeadline] = useState('');
  const [adaptation, setAdaptation] = useState<KbAdaptation | null>(null);
  const current = roadmap.data?.roadmap ?? null;
  const budget = budgetDraft ?? String(current?.plan.weekly_budget_minutes ?? 300);
  const body = { weekly_budget: Number(budget) || null, deadline: deadline || null };
  const keys = [['subjects', 'roadmap', profile.id]];

  const generate = useMutation(() => endpoints.subjects.roadmap.generate(profile.id, body), {
    invalidate: keys,
    success: (r) => `Roadmap v${r.roadmap.version} generated`,
    error: "Couldn't generate the roadmap",
  });
  const adapt = useMutation(() => endpoints.kb.adapt.roadmap(profile.id, body), {
    invalidate: keys,
    success: (r) => `Plan adapted to v${r.adaptation.version}: ${r.adaptation.diff.reason}`,
    error: "Couldn't adapt the roadmap",
  });

  const onAdapt = async () => {
    const r = await adapt.mutate(undefined);
    if (r.ok) setAdaptation(r.data.adaptation);
  };

  return (
    <div className="sj-form-stack">
      <div className="sj-toolbar">
        <Field label="Weekly budget (minutes)">
          <Input type="number" min={60} max={6000} step={30} value={budget} onChange={(e) => setBudgetDraft(e.target.value)} />
        </Field>
        <Field label="Deadline (optional)">
          <DateInput value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
        <Button variant="primary" loading={generate.isPending} disabled={adapt.isPending} onClick={() => void generate.mutate(undefined)}>
          {current ? 'Regenerate (new version)' : 'Generate roadmap'}
        </Button>
        <Button loading={adapt.isPending} disabled={!current || generate.isPending} onClick={() => void onAdapt()}>Adapt to mastery</Button>
        {current && <Badge tone="info" icon={false}>{`v${current.version}`}</Badge>}
      </div>

      {adaptation && (
        <div className="sj-banner" role="status">
          <strong>Plan updated (v{adaptation.version})</strong>
          <span>
            +{plural(adaptation.diff.added_reviews, 'review')}
            {adaptation.diff.removed_topics.length > 0 && ` · −${plural(adaptation.diff.removed_topics.length, 'topic')}`}
            {adaptation.diff.reordered.length > 0 && ` · ${adaptation.diff.reordered.length} reordered`}
          </span>
          {adaptation.diff.reasons.length > 0 && <span className="sj-muted">{adaptation.diff.reasons.join(' · ')}</span>}
          <div className="sj-banner-actions"><Button size="sm" onClick={() => setAdaptation(null)}>Got it</Button></div>
        </div>
      )}

      <PageState
        request={roadmap}
        what="your roadmap"
        skeleton={<Skeleton height="8rem" />}
        isEmpty={(r) => !r.roadmap || r.roadmap.plan.weeks.length === 0}
        empty={{
          title: 'No roadmap yet',
          description: 'Generate a week-by-week plan from the topic dependency graph and time estimates.',
          action: <Button variant="primary" loading={generate.isPending} onClick={() => void generate.mutate(undefined)}>Generate roadmap</Button>,
        }}
      >
        {(r) => (
          <div className="sj-weeks">
            {(r.roadmap?.plan.weeks ?? []).map((w) => (
              <section key={w.week} className="sj-week" aria-label={`Week ${w.week}`}>
                <div className="sj-meta">
                  <Badge tone="primary" icon={false}>{`Week ${w.week}`}</Badge>
                  <span className="sj-meta-item sj-muted">≈ {w.est_mins} min</span>
                </div>
                <ul className="sj-week-topics">
                  {w.topics.map((name, i) => <li key={i}>{name}</li>)}
                </ul>
              </section>
            ))}
          </div>
        )}
      </PageState>
    </div>
  );
}
