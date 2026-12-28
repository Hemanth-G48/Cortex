import { useState } from 'react';
import { PageState } from '../../../app/PageState';
import { useMutation } from '../../../data/useMutation';
import { useRequest } from '../../../data/useRequest';
import { Button, Input, Skeleton } from '../../../design/ui';
import { Check } from '../../../design/icons';
import { endpoints, type ReviewQueueItem, type ReviewQueueResponse, type ReviewRating } from '../../../services/api';
import { Notice } from './Notice';
import { inlineError } from './helpers';
import './practice.css';

// GAP-05: wrong practice answers come back here when due. A typed answer is checked on the server
// (objective answers only); otherwise the learner rates how the recall went.
const RATINGS: { rating: ReviewRating; label: string }[] = [
  { rating: 'again', label: 'Again' },
  { rating: 'hard', label: 'Hard' },
  { rating: 'good', label: 'Good' },
  { rating: 'easy', label: 'Easy' },
];

const newRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function formatDays(days: number): string {
  if (days < 1) return `${Math.max(1, Math.round(days * 1440))} minutes`;
  return `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}`;
}

/** Practice mistakes that are due for spaced review (questions you answered wrong). */
export function ReviewQueuePanel({ topicId }: { topicId: number }) {
  const queue = useRequest<ReviewQueueResponse>(['practice', 'review', 'queue', topicId], () => endpoints.kb.practice.review.queue(topicId));
  const analytics = useRequest(['practice', 'review', 'analytics'], () => endpoints.kb.practice.review.analytics());
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rate = useMutation(
    (v: { item: ReviewQueueItem; body: { rating?: ReviewRating; answer?: string } }) =>
      endpoints.kb.practice.review.rate(v.item.question_id, { ...v.body, request_id: newRequestId() }),
    { invalidate: [['practice', 'review', 'analytics']], error: "Couldn't record that review" },
  );

  const submit = async (item: ReviewQueueItem, body: { rating?: ReviewRating; answer?: string }) => {
    setBusyId(item.question_id);
    setError(null);
    setMessage(null);
    const r = await rate.mutate({ item, body });
    if (r.ok) {
      queue.mutate((prev) => ({ ...(prev ?? { count: 0, items: [] }), items: (prev?.items ?? []).filter((i) => i.question_id !== item.question_id) }));
      setMessage(`Scheduled again in ${formatDays(r.data.interval_days)}.`);
    } else {
      setError(inlineError(r.error));
    }
    setBusyId(null);
  };

  const a = analytics.data;
  return (
    <section className="pr-card" aria-label="Review queue">
      <div className="pr-card-head">
        <h3 className="pr-card-title">Review queue</h3>
        {a && <span className="pr-small">{a.due} due · {a.active} in queue · {a.reviews} reviews</span>}
      </div>
      <p className="pr-small">Questions you answer wrong come back here on a spaced schedule. Type an answer to have the server check it, or rate how well you recalled it.</p>
      {message && <p role="status" className="pr-small"><Check size={14} aria-hidden="true" /> {message}</p>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <PageState
        request={queue}
        what="the review queue"
        isEmpty={(d) => (d.items ?? []).length === 0}
        skeleton={<div className="pr-list"><Skeleton height="5rem" /><Skeleton height="5rem" /></div>}
        empty={{ title: 'Nothing is due', description: 'Wrong answers from adaptive practice show up here when they are due again.' }}
      >
        {(data) => (
          <ol className="pr-list">
            {data.items.map((item) => (
              <li key={item.question_id} className="pr-card">
                <p className="pr-q-text">{item.question.question}</p>
                {item.question.options.length > 0 && (
                  <ul className="pr-q-options">
                    {item.question.options.map((o) => <li key={o}>{o}</li>)}
                  </ul>
                )}
                <div className="pr-row">
                  <div className="pr-grow">
                    <Input
                      aria-label={`Your answer to: ${item.question.question}`}
                      placeholder="Your answer"
                      value={typed[item.question_id] ?? ''}
                      onChange={(e) => setTyped((prev) => ({ ...prev, [item.question_id]: e.target.value }))}
                    />
                  </div>
                  <Button
                    variant="primary"
                    disabled={busyId === item.question_id || !(typed[item.question_id] ?? '').trim()}
                    onClick={() => void submit(item, { answer: (typed[item.question_id] ?? '').trim() })}
                  >
                    Check answer
                  </Button>
                </div>
                <div className="pr-row">
                  <span className="pr-small">How did it go?</span>
                  {RATINGS.map(({ rating, label }) => (
                    <Button key={rating} size="sm" disabled={busyId === item.question_id} onClick={() => void submit(item, { rating })}>
                      {label}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        )}
      </PageState>
    </section>
  );
}
