import { useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Button, Field, Input, SectionHeader, Select, Skeleton } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { KbReviewPresetId, KbReviewStrategies, KbReviewStrategyView } from '../../services/api/types/kb';
import '../curriculum/curriculum.css';

// GAP-02: choose the review strategy for one subject. The server stores the
// binding and applies it from the next review; this card only sends the choice.

const RETENTION_MIN = 0.7;
const RETENTION_MAX = 0.99;

const SOURCE_LABEL: Record<KbReviewStrategyView['effective']['source'], string> = {
  binding: 'a saved choice',
  global: 'the default',
};

export function ReviewStrategyCard({ subjectId }: { subjectId: number }) {
  // Presets and the subject's effective choice arrive together, as before.
  const current = useRequest(['kb', 'review', 'strategy', subjectId], async () => {
    const [catalog, view] = await Promise.all([endpoints.kb.review.strategies(), endpoints.kb.review.getStrategy({ subject_id: subjectId })]);
    return { catalog, view } satisfies { catalog: KbReviewStrategies; view: KbReviewStrategyView };
  });
  // null = untouched: show what the server says is in effect.
  const [preset, setPreset] = useState<KbReviewPresetId | null>(null);
  const [retention, setRetention] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'saved'; text: string } | null>(null);

  const save = useMutation((body: { preset: KbReviewPresetId; desired_retention: number }) =>
    endpoints.kb.review.setStrategy({ scope: 'subject', subject_id: subjectId, ...body }),
  );

  return (
    <section className="sj-section" aria-label="Review strategy">
      <SectionHeader level={2} title="Review strategy" description="How often this subject's cards come back for review." />
      <PageState
        request={current}
        what="review strategies"
        skeleton={<Skeleton height="6rem" />}
        isEmpty={() => false}
      >
        {({ catalog: cat, view }) => {
          const activePreset = preset ?? view.effective.preset;
          const activeRetention = retention ?? String(view.effective.desired_retention);
          const description = cat.items.find((p) => p.id === activePreset)?.description;

          const choosePreset = (id: KbReviewPresetId) => {
            setPreset(id);
            const p = cat.items.find((x) => x.id === id);
            if (p) setRetention(String(p.desired_retention));
          };

          const onSave = async () => {
            setMessage(null);
            const value = Number(activeRetention);
            if (!Number.isFinite(value) || value < RETENTION_MIN || value > RETENTION_MAX) {
              setMessage({ kind: 'error', text: `Desired retention must be between ${RETENTION_MIN.toFixed(2)} and ${RETENTION_MAX.toFixed(2)}.` });
              return;
            }
            const r = await save.mutate({ preset: activePreset, desired_retention: value });
            if (r.ok) {
              current.mutate((prev) => (prev ? { ...prev, view: r.data } : prev) as NonNullable<typeof prev>);
              setMessage({ kind: 'saved', text: 'Saved. The new strategy applies from the next review.' });
            } else {
              setMessage({ kind: 'error', text: `The review strategy failed to save (${r.error.userMessage}).` });
            }
          };

          return (
            <div className="sj-form-stack">
              <p className="sj-note">Currently using {view.effective.preset} ({SOURCE_LABEL[view.effective.source]}).</p>
              <div className="sj-toolbar">
                <Field label="Strategy">
                  <Select value={activePreset} onChange={(e) => choosePreset(e.target.value as KbReviewPresetId)}>
                    {cat.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
                <Field label="Desired retention" help={`${RETENTION_MIN.toFixed(2)} to ${RETENTION_MAX.toFixed(2)}`}>
                  <Input type="number" step="0.01" min={RETENTION_MIN} max={RETENTION_MAX} value={activeRetention} onChange={(e) => setRetention(e.target.value)} />
                </Field>
                <Button variant="primary" loading={save.isPending} onClick={() => void onSave()}>Save strategy</Button>
              </div>
              {description && <p className="sj-note">{description}</p>}
              <div aria-live="polite">
                {message?.kind === 'error' && <p className="sj-error" role="alert">{message.text}</p>}
                {message?.kind === 'saved' && <p className="sj-note" role="status">{message.text}</p>}
              </div>
            </div>
          );
        }}
      </PageState>
    </section>
  );
}

export default ReviewStrategyCard;
