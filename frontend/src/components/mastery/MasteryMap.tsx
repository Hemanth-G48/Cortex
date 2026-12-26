import { useCallback, useEffect, useState } from 'react';
import { endpoints } from '../../services/api';
import type { KbKnowledgeType, KbMasteryGateTopic, KbMasteryStage } from '../../services/api/types/kb';
import { StateLabel } from './StateLabel';

// GAP-01: per-objective mastery gates for one curriculum subject. The stage and
// the gate come from the server; this component shows them and sends the
// learner's own decisions (mark mastered, defer, remove an override, knowledge type).

const STAGE_LABEL: Record<KbMasteryStage, string> = {
  not_started: 'Not started',
  explain: 'Building evidence',
  practice: 'Practising',
  completed: 'Mastered',
};

const KNOWLEDGE_TYPES: KbKnowledgeType[] = ['memory', 'procedure', 'concept', 'design'];

export function MasteryMap({ subjectId }: { subjectId: number }) {
  const [items, setItems] = useState<KbMasteryGateTopic[] | null>(null);
  const [error, setError] = useState('');
  const [busyTopic, setBusyTopic] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setError('');
      const overview = await endpoints.kb.mastery.overview({ subject_id: subjectId });
      setItems(overview.items);
    } catch {
      setError('The mastery map failed to load.');
    }
  }, [subjectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (topicId: number, run: () => Promise<unknown>) => {
    setBusyTopic(topicId);
    setError('');
    try {
      await run();
      await load();
    } catch {
      setError('That change failed. Try again.');
    } finally {
      setBusyTopic(null);
    }
  };

  if (items === null) {
    return error ? (
      <div>
        <p role="alert">{error}</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
          Retry
        </button>
      </div>
    ) : (
      <p>Loading the mastery map…</p>
    );
  }

  const cleared = items.filter((t) => t.gate.cleared).length;
  return (
    <section aria-labelledby="mastery-map-heading" style={{ marginBottom: 16 }}>
      <h3 id="mastery-map-heading">Mastery map</h3>
      {items.length === 0 ? (
        <p>No topics in this subject yet.</p>
      ) : (
        <p>
          {cleared} of {items.length} objectives cleared
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {items.map((t) => (
          <li key={t.topic_id} style={{ padding: '8px 0', borderTop: '1px solid var(--border, #e5e7eb)' }}>
            <div>
              <strong>{t.topic_name}</strong> · {STAGE_LABEL[t.stage]}
              {t.override?.action === 'defer' && ' · deferred'}
            </div>
            <StateLabel state={t.state} reason={t.state_reason} />
            <div style={{ fontSize: 13, opacity: 0.8 }}>{t.gate.reason}</div>
            {!t.gate.cleared && t.gate.missing.length > 0 && (
              <div style={{ fontSize: 13 }}>Still needed: {t.gate.missing.join('; ')}</div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <label>
                Knowledge type{' '}
                <select
                  value={t.knowledge_type}
                  disabled={busyTopic === t.topic_id}
                  onChange={(e) =>
                    act(t.topic_id, () =>
                      endpoints.kb.mastery.setKnowledgeType(t.topic_id, e.target.value as KbKnowledgeType),
                    )
                  }
                >
                  {KNOWLEDGE_TYPES.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              {t.override ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busyTopic === t.topic_id}
                  onClick={() => act(t.topic_id, () => endpoints.kb.mastery.clearOverride(t.topic_id))}
                >
                  Remove override
                </button>
              ) : (
                <>
                  {!t.gate.cleared && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busyTopic === t.topic_id}
                      onClick={() =>
                        act(t.topic_id, () =>
                          endpoints.kb.mastery.override(t.topic_id, {
                            action: 'master',
                            reason: 'Marked mastered from the mastery map',
                          }),
                        )
                      }
                    >
                      Mark mastered
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busyTopic === t.topic_id}
                    onClick={() =>
                      act(t.topic_id, () =>
                        endpoints.kb.mastery.override(t.topic_id, {
                          action: 'defer',
                          reason: 'Deferred from the mastery map',
                        }),
                      )
                    }
                  >
                    Defer
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default MasteryMap;
