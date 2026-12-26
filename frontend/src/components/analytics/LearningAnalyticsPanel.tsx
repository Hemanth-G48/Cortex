import { useEffect, useId, useState, type ReactNode } from 'react';
import { endpoints, type KbLearningAnalytics } from '../../services/api';

/**
 * Learning analytics for Weekly Review and Analytics (P6-INT-3, P6-29 contract).
 *
 * Every metric shows its definition from the server: on hover and on keyboard
 * focus of its info button. A failed or missing route hides the panel behind a
 * short notice. Ratios show as percentages here; exam readiness stays buckets-only.
 */

type Metrics = KbLearningAnalytics['metrics'];

const LABELS: Record<keyof Metrics, string> = {
  topic_progress: 'Topics by state',
  mastery_trend: 'Observed results per week',
  revision_completion: 'Revision completion',
  practice_accuracy: 'Practice accuracy',
  consistency: 'Study days',
  planned_vs_completed: 'Planned tasks completed',
  weak_topic_distribution: 'Topics needing work',
  readiness_evidence: 'Readiness buckets',
};

const STATE_NAMES: Record<string, string> = {
  not_assessed: 'Not assessed',
  insufficient_evidence: 'Insufficient evidence',
  learning: 'Learning',
  developing: 'Developing',
  proficient: 'Proficient',
  strong: 'Strong',
};

const NONE = 'No data in this window';

const pct = (v: number) => `${Math.round(v * 100)}%`;

const MetricRow = ({ label, definition, children }: { label: string; definition: string; children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  return (
    <div className="dash-row" style={{ alignItems: 'flex-start' }}>
      <span style={{ fontSize: '0.78rem', fontWeight: 600, minWidth: '11rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
        {label}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label={`About ${label}`}
          aria-describedby={open ? tipId : undefined}
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          style={{ padding: '0 0.3rem', lineHeight: 1.2, color: 'var(--text-secondary)' }}
        >
          ⓘ
        </button>
        {open && (
          <span
            role="tooltip"
            id={tipId}
            style={{
              position: 'absolute', zIndex: 5, maxWidth: '20rem', padding: '0.4rem 0.55rem', borderRadius: 6,
              background: 'var(--bg-card, #fff)', border: '1px solid var(--border)', fontSize: '0.72rem', fontWeight: 400,
              color: 'var(--text-secondary)',
            }}
          >
            {definition}
          </span>
        )}
      </span>
      <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{children}</span>
    </div>
  );
};

const valueFor = (key: keyof Metrics, m: Metrics, windowDays: number): ReactNode => {
  switch (key) {
    case 'topic_progress': {
      const v = m.topic_progress.value;
      return Object.entries(STATE_NAMES).map(([k, name]) => `${name} ${v[k as keyof typeof v] ?? 0}`).join(' · ');
    }
    case 'mastery_trend': {
      const total = m.mastery_trend.value.reduce((n, r) => n + r.observed_results, 0);
      return total === 0 ? NONE : `${total} observed results`;
    }
    case 'revision_completion': {
      const r = m.revision_completion;
      if (r.value == null) return NONE;
      return (
        <>
          <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{pct(r.value)}</span>
          <span> · {r.items_reviewed ?? 0} of {r.items_due ?? 0} items</span>
        </>
      );
    }
    case 'practice_accuracy': {
      const p = m.practice_accuracy;
      if (p.value == null) return NONE;
      return (
        <>
          <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{pct(p.value)}</span>
          <span> · {p.correct ?? 0} of {p.verified_answers ?? 0} verified answers correct</span>
        </>
      );
    }
    case 'consistency':
      return `${m.consistency.value} of ${windowDays} days`;
    case 'planned_vs_completed': {
      const p = m.planned_vs_completed;
      if (p.value == null) return NONE;
      return (
        <>
          <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{pct(p.value)}</span>
          <span> · {p.completed ?? 0} of {p.scheduled ?? 0} tasks</span>
        </>
      );
    }
    case 'weak_topic_distribution': {
      const v = m.weak_topic_distribution.value;
      return `${(v.learning ?? 0) + (v.developing ?? 0)} topics`;
    }
    case 'readiness_evidence': {
      const rows = m.readiness_evidence.value;
      if (rows.length === 0) return 'No topics yet';
      return rows
        .map((r) => `strong ${r.strong} · weak ${r.weak} · insufficient ${r.insufficient_evidence} · gaps ${r.prerequisite_gaps}`)
        .join(' | ');
    }
  }
};

export const LearningAnalyticsPanel = () => {
  const [data, setData] = useState<KbLearningAnalytics | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');

  useEffect(() => {
    let live = true;
    // Inside try: a missing route (or a mock without it) must degrade, not throw during render.
    const run = async () => {
      try {
        const res = await endpoints.kb.learningAnalytics.get();
        if (live) { setData(res); setStatus('ok'); }
      } catch {
        if (live) setStatus('error');
      }
    };
    void run();
    return () => { live = false; };
  }, []);

  if (status === 'error') {
    return <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Learning analytics unavailable.</p>;
  }
  if (status === 'loading' || !data) {
    return <p role="status" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Loading learning analytics…</p>;
  }

  const keys = Object.keys(LABELS) as (keyof Metrics)[];
  return (
    <section className="page-section" aria-labelledby="learning-analytics-heading" style={{ position: 'relative' }}>
      <div className="dash-sec-head">
        <h2 id="learning-analytics-heading">Learning analytics</h2>
        <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>last {data.window_days} days</span>
      </div>
      <div className="card">
        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0 0 0.5rem' }}>
          Observed evidence only. Not counted: {data.excluded.join(', ')}.
        </p>
        {keys.map((k) => (
          <MetricRow key={k} label={LABELS[k]} definition={data.metrics[k].definition}>
            {valueFor(k, data.metrics, data.window_days)}
          </MetricRow>
        ))}
      </div>
    </section>
  );
};
