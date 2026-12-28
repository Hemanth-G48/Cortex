import { useId } from 'react';
import { Link } from 'react-router-dom';
import type { KbExamReadiness, KbExamReadinessTopic } from '../../services/api';
import './dash.css';

/**
 * Exam readiness on the Overview (DASH-4, P6-INT-1).
 *
 * Buckets only (D20): no percentage, grade or score is rendered. The engine
 * ``reason`` sentences are not shown here; they carry the gate score.
 */

const GROUPS: { key: keyof KbExamReadiness['buckets']; label: string }[] = [
  { key: 'strong', label: 'Strong' },
  { key: 'weak', label: 'Weak' },
  { key: 'prerequisite_gaps', label: 'Prerequisite gaps' },
  { key: 'insufficient_evidence', label: 'Insufficient evidence' },
];

const names = (topics: { name?: string; topic_name?: string; topic_id: number }[]) =>
  topics.length === 0 ? '—' : topics.map((t) => t.name ?? t.topic_name ?? `Topic ${t.topic_id}`).join(', ');

export const ExamReadinessCard = ({ data }: { data: KbExamReadiness }) => {
  const headId = useId();
  const b = data.buckets;
  const dayLabel = data.days_remaining == null
    ? 'No exam date set'
    : `${data.days_remaining} ${data.days_remaining === 1 ? 'day' : 'days'} to exam`;

  return (
    <section className="md-card" aria-labelledby={headId}>
      <div className="md-card-head">
        <div>
          <h2 id={headId} className="md-card-title">Exam readiness</h2>
          <p className="md-card-sub">Buckets from observed results only. Nothing here is a prediction.</p>
        </div>
        <div className="md-card-tools">
          <span className="md-meta">{dayLabel}</span>
          <Link className="ds-btn ds-btn-ghost ds-btn-sm" to={`/subjects/${data.subject_id}`}>Open subject →</Link>
        </div>
      </div>
      <dl className="md-defs">
        {GROUPS.map((g) => (
          <div key={g.key} className="md-def">
            <dt>
              <span>{g.label}</span>
              {b[g.key].length > 0 && <span className="md-meta"> ({b[g.key].length})</span>}
            </dt>
            <dd>{names(b[g.key] as KbExamReadinessTopic[])}</dd>
          </div>
        ))}
        {data.priority_revision.length > 0 && (
          <div className="md-def">
            <dt>Revise first</dt>
            <dd>{names(data.priority_revision)}</dd>
          </div>
        )}
      </dl>
      <p className="md-note">
        Course weighting: {data.weighting}. Confidence: {data.confidence}.
      </p>
      {data.data_limitations.length > 0 && (
        <ul aria-label="Data limitations" className="md-ul">
          {data.data_limitations.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
};
