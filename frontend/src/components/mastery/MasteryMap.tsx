import { useCallback, useEffect, useState } from 'react';
import { endpoints } from '../../services/api';
import type { KbKnowledgeType, KbMasteryOverview, KbMasteryStage } from '../../services/api/types/kb';

// GAP-01: per-objective mastery gates for one curriculum subject. Stages and
// the gate come from the server; this component only displays and sends the
// learner's decisions (override, defer, knowledge type).

const STAGE_LABEL: Record<KbMasteryStage, string> = {
  diagnostic: 'Not started',
  explain: 'Building evidence',
  practice: 'Practising',
  review: 'Needs review',
  completed: 'Mastered',
};

const ACTION_LABEL: Record<string, string> = {
  probe: 'Probe',
  teach: 'Teach',
  practice: 'Practise',
  review: 'Review',
  complete: 'Done',
};

const KNOWLEDGE_TYPES: KbKnowledgeType[] = ['memory', 'procedure', 'concept', 'design'];

export function MasteryMap({ subjectId }: { subjectId: number }) {
  const [overview, setOverview] = useState<KbMasteryOverview | null>(null);
  const [error, setError] = useState('');
  const [busyTopic, setBusyTopic] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setError('');
      setOverview(await endpoints.kb.masteryOverview(subjectId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the mastery map.');
    }
  }, [subjectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (topicId: number, run: () => Promise<unknown>) => {
    setBusyTopic(topicId);
    try {
      await run();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this objective.');
    } finally {
      setBusyTopic(null);
    }
  };

  if (!overview) {
    return error ? <p role="alert">{error}</p> : <p>Loading the mastery map…</p>;
  }

  const next = overview.next_objective;
  return (
    <section aria-labelledby="mastery-map-heading" style={{ marginBottom: 16 }}>
      <h3 id="mastery-map-heading">Mastery map</h3>
      <p>
        {overview.summary.cleared} of {overview.summary.total} objectives cleared
        {overview.summary.deferred > 0 ? ` · ${overview.summary.deferred} deferred` : ''}
      </p>
      {next && (
        <p>
          Next: <strong>{next.name}</strong> ({ACTION_LABEL[next.next_action] ?? next.next_action})
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {overview.topics.map((t) => (
          <li key={t.topic_id} style={{ padding: '8px 0', borderTop: '1px solid var(--border, #e5e7eb)' }}>
            <div>
              <strong>{t.name}</strong> · {STAGE_LABEL[t.stage]}
              {t.deferred && ' · deferred'}
            </div>
            <div style={{ fontSize: 13, opacity: 0.8 }}>{t.reason}</div>
            {t.prereq_unmet_ids.length > 0 && (
              <div style={{ fontSize: 13 }}>Prerequisites not yet cleared</div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <label>
                Knowledge type{' '}
                <select
                  value={t.knowledge_type}
                  disabled={busyTopic === t.topic_id}
                  onChange={(e) =>
                    act(t.topic_id, () =>
                      endpoints.kb.setKnowledgeType(t.topic_id, e.target.value as KbKnowledgeType),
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
                  disabled={busyTopic === t.topic_id}
                  onClick={() => act(t.topic_id, () => endpoints.kb.clearMasteryOverride(t.topic_id))}
                >
                  {t.override === 'defer' ? 'Resume' : 'Clear mastered mark'}
                </button>
              ) : (
                <>
                  {!t.cleared && (
                    <button
                      type="button"
                      disabled={busyTopic === t.topic_id}
                      onClick={() =>
                        act(t.topic_id, () => endpoints.kb.setMasteryOverride(t.topic_id, 'override'))
                      }
                    >
                      Mark mastered
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyTopic === t.topic_id}
                    onClick={() => act(t.topic_id, () => endpoints.kb.setMasteryOverride(t.topic_id, 'defer'))}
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
