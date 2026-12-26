import { useId } from 'react';
import { Link } from 'react-router-dom';
import type { KbExamReadiness, KbExamReadinessTopic } from '../../services/api';

/**
 * Exam readiness on the Dashboard (DASH-4, P6-INT-1).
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
    <section className="page-section" aria-labelledby={headId}>
      <div className="dash-sec-head">
        <h2 id={headId}>Exam readiness</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{dayLabel}</span>
          <Link className="btn btn-ghost btn-sm" to={`/subjects/${data.subject_id}`}>Open subject →</Link>
        </div>
      </div>
      <div className="card">
        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0 0 0.5rem' }}>
          Buckets from observed results only. Nothing here is a prediction.
        </p>
        {GROUPS.map((g) => (
          <div key={g.key} className="dash-row" style={{ alignItems: 'baseline' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 600, minWidth: '11rem' }}>
              <span>{g.label}</span>
              {b[g.key].length > 0 && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({b[g.key].length})</span>}
            </span>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              {names(b[g.key] as KbExamReadinessTopic[])}
            </span>
          </div>
        ))}
        {data.priority_revision.length > 0 && (
          <div className="dash-row" style={{ alignItems: 'baseline' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 600, minWidth: '11rem' }}>Revise first</span>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{names(data.priority_revision)}</span>
          </div>
        )}
        <p style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', margin: '0.5rem 0 0.25rem' }}>
          Course weighting: {data.weighting}. Confidence: {data.confidence}.
        </p>
        {data.data_limitations.length > 0 && (
          <ul aria-label="Data limitations" style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: 0, paddingLeft: '1.1rem' }}>
            {data.data_limitations.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
      </div>
    </section>
  );
};
