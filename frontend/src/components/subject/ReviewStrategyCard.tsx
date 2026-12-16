import { useEffect, useState } from 'react';
import { endpoints } from '../../services/api';
import type {
  KbReviewPresetId,
  KbReviewStrategies,
  KbReviewStrategyView,
} from '../../services/api/types/kb';

// GAP-02: choose the review strategy for one subject. The server stores the
// binding and applies it from the next review; this card only sends the choice.

const SOURCE_LABEL: Record<KbReviewStrategyView['effective']['source'], string> = {
  topic: 'this topic',
  subject: 'this subject',
  default: 'the default',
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
          endpoints.kb.reviewStrategies(),
          endpoints.kb.reviewStrategy('subject', subjectId),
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
    const p = catalog?.presets.find((x) => x.id === id);
    if (p) setRetention(String(p.desired_retention));
  };

  const save = async () => {
    setError('');
    setSaved('');
    const value = Number(retention);
    const bounds = catalog?.bounds.desired_retention ?? [0.7, 0.99];
    if (!Number.isFinite(value) || value < bounds[0] || value > bounds[1]) {
      setError(`Desired retention must be between ${bounds[0]} and ${bounds[1]}.`);
      return;
    }
    setSaving(true);
    try {
      const updated = await endpoints.kb.saveReviewStrategy({
        scope: 'subject',
        scope_id: subjectId,
        preset,
        desired_retention: value,
      });
      setView(updated);
      setSaved('Saved. The new strategy applies from the next review.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the review strategy.');
    } finally {
      setSaving(false);
    }
  };

  if (!catalog || !view) {
    return error ? <p role="alert">{error}</p> : <p>Loading review strategies…</p>;
  }

  const current = catalog.presets.find((p) => p.id === preset);
  return (
    <section aria-labelledby="review-strategy-heading" style={{ marginBottom: 16 }}>
      <h3 id="review-strategy-heading">Review strategy</h3>
      <p style={{ fontSize: 13, opacity: 0.8 }}>
        Currently using {view.effective.preset} from {SOURCE_LABEL[view.effective.source]}.
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label>
          Strategy{' '}
          <select value={preset} onChange={(e) => choosePreset(e.target.value as KbReviewPresetId)}>
            {catalog.presets.map((p) => (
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
            min={catalog.bounds.desired_retention[0]}
            max={catalog.bounds.desired_retention[1]}
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
            style={{ width: 90 }}
          />
        </label>
        <button type="button" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save strategy'}
        </button>
      </div>
      {current && <p style={{ fontSize: 13 }}>{current.description}</p>}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved}</p>}
    </section>
  );
}

export default ReviewStrategyCard;
