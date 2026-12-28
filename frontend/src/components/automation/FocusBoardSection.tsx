import { Link } from 'react-router-dom';
import { Badge, Button, SectionHeader } from '../../design/ui';
import { PageState } from '../../app/PageState';
import type { UseRequestResult } from '../../data/useRequest';
import type { FocusBoard } from '../../services/api';
import { plural } from '../../utils/insights';
import './automation.css';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);

interface Props {
  request: UseRequestResult<FocusBoard>;
  /** Topic whose session is starting (one at a time). */
  startingId: number | null;
  onStart: (topicId: number) => void;
}

/** "What should I study right now?": the readiness board, deterministic, one explicit Study now per topic. */
export function FocusBoardSection({ request, startingId, onStart }: Props) {
  const board = request.data;
  return (
    <section className="au-section" aria-label="What should I study right now?">
      <SectionHeader
        title="What should I study right now?"
        description="Exam-aware readiness: forecast plus next action. Deterministic; nothing here calls the AI."
        actions={
          board && (
            <span className="au-badges">
              {board.at_risk_count > 0 && <Badge tone="danger">{board.at_risk_count} subject{board.at_risk_count === 1 ? '' : 's'} at risk</Badge>}
              {board.exam_approaching.length > 0 && <Badge tone="warning">{board.exam_approaching.length} exam{board.exam_approaching.length === 1 ? '' : 's'} within 14 days</Badge>}
            </span>
          )
        }
      />
      <PageState
        request={request}
        what="the study board"
        isEmpty={(b) => b.recommendations.length === 0}
        empty={{
          title: 'No study recommendations yet',
          description: 'Import a syllabus and confirm its topics to get a study-now board.',
          action: <Link className="ds-btn ds-btn-secondary ds-btn-md" to="/subjects?tab=import"><span className="ds-btn-label">Import a syllabus</span></Link>,
        }}
      >
        {(b) => (
          <ul className="au-panel au-list" aria-label="Study recommendations">
            {b.recommendations.map((r) => (
              <li key={r.topic_id} className="au-row">
                <Badge tone={r.ready ? 'success' : 'warning'}>{r.ready ? 'Ready' : 'Blocked'}</Badge>
                <span className="au-row-main">
                  <span className="au-row-title">{r.topic_name}</span>
                  {r.subject_readiness && (
                    <span className="au-row-meta">
                      Readiness {pct(r.subject_readiness.readiness)}
                      {r.subject_readiness.exam_days_until != null && <> · exam in {plural(r.subject_readiness.exam_days_until, 'day')}</>}
                      {r.subject_readiness.at_risk && <> · at risk</>}
                    </span>
                  )}
                  {r.reasons && (
                    <span className="au-row-meta">
                      Weak {pct(r.reasons.weakness)} · due reviews {pct(r.reasons.due_reviews)} · concept gaps {pct(r.reasons.concept_gaps)} · exam proximity {pct(r.reasons.exam_proximity)}
                    </span>
                  )}
                </span>
                <span className="au-row-end">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={startingId === r.topic_id}
                    disabled={startingId !== null && startingId !== r.topic_id}
                    aria-label={`Study ${r.topic_name} now`}
                    onClick={() => onStart(r.topic_id)}
                  >
                    {startingId === r.topic_id ? 'Starting…' : 'Study now'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </section>
  );
}
