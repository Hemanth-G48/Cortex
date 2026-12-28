import { useCallback, useEffect, useState } from 'react';
import { endpoints } from '../../../services/api';
import type { KbKnowledgeType, KbMasteryGateTopic, KbMasteryStage } from '../../../services/api/types/kb';
import { Button, Field, Select } from '../../../design/ui';
import { StateLabel } from './StateLabel';
import './mastery.css';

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
      <div className="md-stack">
        <p role="alert" className="md-note is-error">{error}</p>
        <div>
          <Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>
        </div>
      </div>
    ) : (
      <p role="status" className="md-meta">Loading the mastery map…</p>
    );
  }

  const cleared = items.filter((t) => t.gate.cleared).length;
  return (
    <section aria-labelledby="mastery-map-heading" className="md-stack">
      <h3 id="mastery-map-heading" className="md-card-title">Mastery map</h3>
      {items.length === 0 ? (
        <p className="md-empty">No topics in this subject yet.</p>
      ) : (
        <p className="md-meta">
          {cleared} of {items.length} objectives cleared
        </p>
      )}
      {error && <p role="alert" className="md-note is-error">{error}</p>}
      <ul className="md-list">
        {items.map((t) => (
          <li key={t.topic_id} className="md-item">
            <div>
              <strong className="md-strong">{t.topic_name}</strong> · {STAGE_LABEL[t.stage]}
              {t.override?.action === 'defer' && ' · deferred'}
            </div>
            <StateLabel state={t.state} reason={t.state_reason} />
            <div className="md-meta">{t.gate.reason}</div>
            {!t.gate.cleared && t.gate.missing.length > 0 && (
              <div className="md-meta">Still needed: {t.gate.missing.join('; ')}</div>
            )}
            <div className="md-form-row md-mastery-actions">
              <Field label="Knowledge type" className="md-mastery-type">
                <Select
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
                </Select>
              </Field>
              {t.override ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyTopic === t.topic_id}
                  onClick={() => act(t.topic_id, () => endpoints.kb.mastery.clearOverride(t.topic_id))}
                >
                  Remove override
                </Button>
              ) : (
                <>
                  {!t.gate.cleared && (
                    <Button
                      size="sm"
                      variant="secondary"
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
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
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
                  </Button>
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
