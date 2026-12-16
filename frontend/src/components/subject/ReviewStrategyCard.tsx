import { useEffect, useState } from 'react';
import { endpoints } from '../../services/api';
import type {
  KbReviewPresetId,
  KbReviewStrategies,
  KbReviewStrategyView,
} from '../../services/api/types/kb';

// GAP-02: choose the review strategy for one subject. The server stores the
// binding and applies it from the next review; this card only sends the choice.

const RETENTION_MIN = 0.7;
const RETENTION_MAX = 0.99;

const SOURCE_LABEL: Record<KbReviewStrategyView['effective']['source'], string> = {
  binding: 'a saved choice',
  global: 'the default',
};

export function ReviewStrategyCard({ subjectId }: { subjectId: number }) {
  const [catalog, setCatalog] = useState<KbReviewStrategies | null>(null);
  const [view, setView] = useState<KbReviewStrategyView | null>(null);
  const [preset, setPreset] = useState<KbReviewPresetId>('daily-long-term');
  const [retention, setRetention] = useState<string>('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cat, current] = await Promise.all([
          endpoints.kb.review.strategies(),
          endpoints.kb.review.getStrategy({ subject_id: subjectId }),
        ]);
        if (cancelled) return;
        setCatalog(cat);
        setView(current);
        setPreset(current.effective.preset);
        setRetention(String(current.effective.desired_retention));
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load review strategies.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subjectId]);

  const choosePreset = (id: KbReviewPresetId) => {
    setPreset(id);
    const p = catalog?.items.find((x) => x.id === id);
    if (p) setRetention(String(p.desired_retention));
  };

  const save = async () => {
    setError('');
    setSaved('');
    const value = Number(retention);
    if (!Number.isFinite(value) || value < RETENTION_MIN || value > RETENTION_MAX) {
      setError(`Desired retention must be between ${RETENTION_MIN.toFixed(2)} and ${RETENTION_MAX.toFixed(2)}.`);
      return;
    }
    setSaving(true);
    try {
      const updated = await endpoints.kb.review.setStrategy({
        scope: 'subject',
        subject_id: subjectId,
        preset,
        desired_retention: value,
      });
      setView(updated);
      setSaved('Saved. The new strategy applies from the next review.');
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error';
      setError(`The review strategy failed to save (${reason}).`);
    } finally {
      setSaving(false);
    }
  };

  if (!catalog || !view) {
    return error ? <p role="alert">{error}</p> : <p>Loading review strategies…</p>;
  }

  const current = catalog.items.find((p) => p.id === preset);
  return (
    <section aria-labelledby="review-strategy-heading" style={{ marginBottom: 16 }}>
      <h3 id="review-strategy-heading">Review strategy</h3>
      <p style={{ fontSize: 13, opacity: 0.8 }}>
        Currently using {view.effective.preset} ({SOURCE_LABEL[view.effective.source]}).
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label>
          Strategy{' '}
          <select value={preset} onChange={(e) => choosePreset(e.target.value as KbReviewPresetId)}>
            {catalog.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Desired retention{' '}
          <input
            type="number"
            step="0.01"
            min={RETENTION_MIN}
            max={RETENTION_MAX}
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
            style={{ width: 90 }}
          />
        </label>
        <button type="button" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save strategy'}
        </button>
      </div>
      {current?.description && <p style={{ fontSize: 13 }}>{current.description}</p>}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved}</p>}
    </section>
  );
}

export default ReviewStrategyCard;
