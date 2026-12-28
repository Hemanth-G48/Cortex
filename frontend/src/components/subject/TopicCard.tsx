import { useState } from 'react';
import { Badge, Button, Checkbox, Field, Input, Select, type Tone } from '../../design/ui';
import type { TopicItem, TopicStatus } from '../../services/api';
import '../curriculum/curriculum.css';

const STATUS_TONE: Record<TopicStatus, Tone> = { pending: 'warning', confirmed: 'success', rejected: 'danger', merged: 'neutral' };
const STATUS_LABEL: Record<TopicStatus, string> = { pending: 'Pending', confirmed: 'Confirmed', rejected: 'Rejected', merged: 'Merged' };
const DIFFICULTY = { E: 'Easy', M: 'Medium', H: 'Hard' } as const;

interface TopicCardProps {
  topic: TopicItem;
  /** True while any topic action runs, so a second click cannot race the first. */
  busy: boolean;
  mergeTargets: TopicItem[];
  onConfirm: () => void;
  onReject: () => void;
  onMerge: (intoTopicId: number) => void;
  onDifficulty: (d: string) => void;
  onExpandOutcomes: () => void;
  onCompleteOutcome: (index: number) => void;
  onAddOutcome: (text: string) => void;
}

/** One topic of a syllabus profile: review it (confirm / merge / reject), tune its difficulty, track its outcomes. */
export function TopicCard({ topic, busy, mergeTargets, onConfirm, onReject, onMerge, onDifficulty, onExpandOutcomes, onCompleteOutcome, onAddOutcome }: TopicCardProps) {
  const [newOutcome, setNewOutcome] = useState('');
  const [mergeInto, setMergeInto] = useState('');
  const done = topic.outcomes.filter((o) => o.status === 'done').length;
  const total = topic.outcomes.length;
  const level = topic.difficulty as keyof typeof DIFFICULTY | null;

  return (
    <article className="sj-topic" aria-label={topic.name}>
      <div className="sj-topic-main">
        <div className="sj-topic-head">
          <span className="sj-topic-name">{topic.name}</span>
          <div className="sj-topic-badges">
            {topic.bloom_level && <Badge icon={false} variant="outline">{topic.bloom_level}</Badge>}
            <Badge tone={STATUS_TONE[topic.status] ?? 'neutral'}>{STATUS_LABEL[topic.status] ?? topic.status}</Badge>
          </div>
        </div>

        <div className="sj-meta">
          <span className="sj-meta-item">Difficulty</span>
          <span className="sj-difficulty" role="group" aria-label={`Difficulty: ${level ? DIFFICULTY[level] : 'not set'}`}>
            {(['E', 'M', 'H'] as const).map((d) => (
              <Button
                key={d}
                size="sm"
                variant={level === d ? 'primary' : 'ghost'}
                aria-pressed={level === d}
                aria-label={`Set difficulty to ${DIFFICULTY[d]}`}
                disabled={busy}
                onClick={() => onDifficulty(d)}
              >
                {d}
              </Button>
            ))}
          </span>
          {topic.difficulty_confidence != null && <span className="sj-meta-item">{Math.round(topic.difficulty_confidence * 100)}% confident</span>}
          <span className="sj-meta-item">First pass {topic.first_pass_mins ?? '—'}m</span>
          <span className="sj-meta-item">Review {topic.review_mins ?? '—'}m</span>
          <span className="sj-meta-item">Mastery {topic.mastery_mins ?? '—'}m</span>
          {total > 0 && <span className="sj-meta-item">{done}/{total} outcomes</span>}
        </div>

        {total > 0 && (
          <ul className="sj-outcomes" aria-label={`Learning outcomes for ${topic.name}`}>
            {topic.outcomes.map((o, i) => (
              <li key={i} className={`sj-outcome${o.status === 'done' ? ' is-done' : ''}`}>
                <Checkbox label={o.text} checked={o.status === 'done'} disabled={busy || o.status === 'done'} onChange={() => onCompleteOutcome(i)} />
              </li>
            ))}
          </ul>
        )}

        <form
          className="sj-add-outcome"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newOutcome.trim()) return;
            onAddOutcome(newOutcome.trim());
            setNewOutcome('');
          }}
        >
          <Field label="Add a learning outcome" hideLabel>
            <Input value={newOutcome} onChange={(e) => setNewOutcome(e.target.value)} placeholder="Add a learning outcome…" />
          </Field>
          <Button type="submit" disabled={busy || !newOutcome.trim()}>Add</Button>
          <Button variant="ghost" disabled={busy || total === 0} onClick={onExpandOutcomes}>Expand with AI</Button>
        </form>
      </div>

      {topic.status === 'pending' && (
        <div className="sj-topic-side">
          <Button variant="primary" disabled={busy} onClick={onConfirm}>Confirm</Button>
          <div className="sj-topic-merge">
            <Field label="Merge this topic into…" hideLabel>
              <Select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)}>
                <option value="">Merge into…</option>
                {mergeTargets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Button disabled={busy || !mergeInto} onClick={() => onMerge(Number(mergeInto))}>Merge</Button>
          </div>
          <Button variant="ghost" disabled={busy} onClick={onReject}>Reject</Button>
        </div>
      )}
    </article>
  );
}
