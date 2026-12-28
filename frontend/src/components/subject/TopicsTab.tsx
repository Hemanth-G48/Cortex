import { useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Button, Field, Input, Skeleton, useConfirm } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { SubjectProfile, TopicItem, TopicStatus } from '../../services/api';
import { TopicCard } from './TopicCard';
import '../curriculum/curriculum.css';

const FILTERS = ['all', 'pending', 'confirmed', 'merged', 'rejected'] as const;
const LABEL: Record<(typeof FILTERS)[number], string> = { all: 'All', pending: 'Pending', confirmed: 'Confirmed', merged: 'Merged', rejected: 'Rejected' };

/** Topics of a confirmed profile: generate, review (confirm / merge / reject), difficulty, outcomes, pacing. */
export function TopicsTab({ profile }: { profile: SubjectProfile }) {
  const confirm = useConfirm();
  const [filter, setFilter] = useState<TopicStatus | 'all'>('all');
  const [pacingDraft, setPacingDraft] = useState<string | null>(null);
  const topics = useRequest(['subjects', 'topics', profile.id, filter], () => endpoints.subjects.topics.list(profile.id, filter === 'all' ? undefined : filter), { keepPreviousData: true });
  // Pacing belongs to the user, not to the filter: one request per profile.
  const budget = useRequest(['subjects', 'time-budget', profile.id], () => endpoints.subjects.timeBudget(profile.id));
  const pacing = pacingDraft ?? String(budget.data?.pacing_multiplier ?? 1);
  const refresh = [['subjects', 'topics', profile.id]];

  const generate = useMutation(() => endpoints.subjects.topics.generate(profile.id), {
    invalidate: refresh,
    success: (r) => `Generated ${r.generated} topics${r.fallback ? ' (basic fallback: AI is off or its budget is used)' : ''}`,
    error: "Couldn't generate topics",
  });
  const confirmTopic = useMutation((t: TopicItem) => endpoints.subjects.topics.confirm(profile.id, t.id), { invalidate: refresh, success: (_r, t) => `“${t.name}” confirmed`, error: "Couldn't confirm the topic" });
  const rejectTopic = useMutation((t: TopicItem) => endpoints.subjects.topics.reject(profile.id, t.id), { invalidate: refresh, success: (_r, t) => `“${t.name}” rejected`, error: "Couldn't reject the topic" });
  const mergeTopic = useMutation((v: { from: TopicItem; into: TopicItem }) => endpoints.subjects.topics.merge(profile.id, v.from.id, v.into.id), {
    invalidate: refresh,
    success: (_r, v) => `“${v.from.name}” merged into “${v.into.name}”`,
    error: "Couldn't merge the topics",
  });
  const setDifficulty = useMutation((v: { t: TopicItem; d: string }) => endpoints.subjects.topics.patch(v.t.id, { difficulty: v.d }), {
    invalidate: refresh,
    success: (_r, v) => `Difficulty of “${v.t.name}” set to ${v.d === 'E' ? 'easy' : v.d === 'M' ? 'medium' : 'hard'}`,
    error: "Couldn't change the difficulty",
  });
  const completeOutcome = useMutation((v: { t: TopicItem; i: number }) => endpoints.subjects.outcomes.complete(v.t.id, v.i), { invalidate: refresh, error: "Couldn't mark the outcome done" });
  const addOutcome = useMutation((v: { t: TopicItem; text: string }) => endpoints.subjects.outcomes.add(v.t.id, v.text), { invalidate: refresh, success: 'Outcome added', error: "Couldn't add the outcome" });
  const expand = useMutation((t: TopicItem) => endpoints.subjects.outcomes.expand(t.id), { invalidate: refresh, success: (_r, t) => `Expanded the outcomes of “${t.name}”`, error: "Couldn't expand the outcomes" });
  const savePacing = useMutation((m: number) => endpoints.subjects.pacing(m), {
    invalidate: [['subjects', 'time-budget'], ['subjects', 'topics', profile.id]],
    success: 'Pacing saved',
    error: "Couldn't save the pacing",
  });

  const busy = [generate, confirmTopic, rejectTopic, mergeTopic, setDifficulty, completeOutcome, addOutcome, expand].some((m) => m.isPending);
  const pacingValue = Number(pacing);
  const pacingOk = Number.isFinite(pacingValue) && pacingValue >= 0.1 && pacingValue <= 5;

  const onReject = async (t: TopicItem) => {
    const ok = await confirm({ title: `Reject “${t.name}”?`, message: 'It leaves your plan and cannot be restored from here.', confirmLabel: 'Reject topic', tone: 'danger' });
    if (ok) void rejectTopic.mutate(t);
  };
  const onMerge = async (from: TopicItem, all: TopicItem[], intoId: number) => {
    const into = all.find((x) => x.id === intoId);
    if (!into) return;
    const ok = await confirm({ title: `Merge “${from.name}” into “${into.name}”?`, message: 'The two topics become one. This cannot be undone from here.', confirmLabel: 'Merge topics' });
    if (ok) void mergeTopic.mutate({ from, into });
  };

  return (
    <div className="sj-form-stack">
      <div className="sj-toolbar">
        <Button variant="primary" loading={generate.isPending} disabled={busy && !generate.isPending} onClick={() => void generate.mutate(undefined)}>Generate topics from syllabus</Button>
        <span className="sj-note" role="status">
          {topics.data ? `${topics.data.items.length} topics · ${topics.data.items.filter((t) => t.status === 'pending').length} pending review` : ''}
        </span>
        <form
          className="sj-pacing sj-row-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (pacingOk) void savePacing.mutate(pacingValue);
          }}
        >
          <Field label="Pacing ×" help={pacingOk ? undefined : 'Between 0.1 and 5'} error={pacingOk ? undefined : 'Between 0.1 and 5'}>
            <Input type="number" step={0.1} min={0.1} max={5} value={pacing} onChange={(e) => setPacingDraft(e.target.value)} />
          </Field>
          <Button type="submit" loading={savePacing.isPending} disabled={!pacingOk}>Save pacing</Button>
        </form>
      </div>

      <div className="sj-chips" role="group" aria-label="Filter topics by status">
        {FILTERS.map((st) => (
          <Button key={st} size="sm" variant={filter === st ? 'primary' : 'secondary'} aria-pressed={filter === st} onClick={() => setFilter(st)}>{LABEL[st]}</Button>
        ))}
      </div>

      <PageState
        request={topics}
        what="topics"
        skeleton={<Skeleton height="8rem" />}
        isEmpty={(r) => r.items.length === 0}
        empty={{
          title: filter === 'all' ? 'No topics yet' : `No ${filter} topics`,
          description: filter === 'all' ? 'Generate topics from the parsed syllabus, then review each one.' : 'Pick another filter to see the rest.',
          action: filter === 'all' ? <Button variant="primary" loading={generate.isPending} onClick={() => void generate.mutate(undefined)}>Generate topics from syllabus</Button> : <Button onClick={() => setFilter('all')}>Show all topics</Button>,
        }}
      >
        {(r) => (
          <div className="sj-form-stack">
            {r.items.map((t) => (
              <TopicCard
                key={t.id}
                topic={t}
                busy={busy}
                mergeTargets={r.items.filter((x) => x.id !== t.id)}
                onConfirm={() => void confirmTopic.mutate(t)}
                onReject={() => void onReject(t)}
                onMerge={(intoId) => void onMerge(t, r.items, intoId)}
                onDifficulty={(d) => void setDifficulty.mutate({ t, d })}
                onExpandOutcomes={() => void expand.mutate(t)}
                onCompleteOutcome={(i) => void completeOutcome.mutate({ t, i })}
                onAddOutcome={(text) => void addOutcome.mutate({ t, text })}
              />
            ))}
          </div>
        )}
      </PageState>
    </div>
  );
}
