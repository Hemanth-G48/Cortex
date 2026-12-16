import { useCallback, useEffect, useState } from 'react';
import { endpoints, type ReviewAnalytics, type ReviewQueueItem, type ReviewRating } from '../../services/api';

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

export function ReviewQueuePanel({ topicId }: { topicId: number }) {
  const [items, setItems] = useState<ReviewQueueItem[]>([]);
  const [analytics, setAnalytics] = useState<ReviewAnalytics | null>(null);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [queue, stats] = await Promise.all([
        endpoints.kb.practice.review.queue(topicId),
        endpoints.kb.practice.review.analytics(),
      ]);
      setItems(queue.items ?? []);
      setAnalytics(stats);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [topicId]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (item: ReviewQueueItem, body: { rating?: ReviewRating; answer?: string }) => {
    setBusyId(item.question_id);
    setError(null);
    setMessage(null);
    try {
      const result = await endpoints.kb.practice.review.rate(item.question_id, {
        ...body,
        request_id: newRequestId(),
      });
      setItems((prev) => prev.filter((i) => i.question_id !== item.question_id));
      setMessage(`Scheduled again in ${formatDays(result.interval_days)}.`);
      setAnalytics(await endpoints.kb.practice.review.analytics());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="card" style={{ padding: '1rem' }} aria-label="Review queue">
      <h3 style={{ margin: '0 0 0.25rem' }}>Review queue</h3>
      {analytics && (
        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '0 0 0.75rem' }}>
          {analytics.due} due · {analytics.active} in queue · {analytics.reviews} reviews
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {items.length === 0 ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          Nothing is due. Questions you answer wrong come back here on a spaced schedule.
        </p>
      ) : (
        <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {items.map((item) => (
            <li key={item.question_id} className="card" style={{ padding: '0.75rem' }}>
              <p style={{ margin: '0 0 0.5rem', fontWeight: 600 }}>{item.question.question}</p>
              {item.question.options.length > 0 && (
                <ul style={{ margin: '0 0 0.5rem', paddingLeft: '1.25rem', fontSize: '0.85rem' }}>
                  {item.question.options.map((o) => (
                    <li key={o}>{o}</li>
                  ))}
                </ul>
              )}
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  aria-label={`Your answer to: ${item.question.question}`}
                  value={typed[item.question_id] ?? ''}
                  onChange={(e) => setTyped((prev) => ({ ...prev, [item.question_id]: e.target.value }))}
                  style={{ flex: '1 1 14rem' }}
                />
                <button
                  type="button"
                  disabled={busyId === item.question_id || !(typed[item.question_id] ?? '').trim()}
                  onClick={() => void submit(item, { answer: (typed[item.question_id] ?? '').trim() })}
                >
                  Check answer
                </button>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', alignSelf: 'center' }}>How did it go?</span>
                {RATINGS.map(({ rating, label }) => (
                  <button
                    key={rating}
                    type="button"
                    disabled={busyId === item.question_id}
                    onClick={() => void submit(item, { rating })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function formatDays(days: number): string {
  if (days < 1) return `${Math.max(1, Math.round(days * 1440))} minutes`;
  return `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}`;
}
