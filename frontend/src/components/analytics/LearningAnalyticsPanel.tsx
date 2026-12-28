import type { ReactNode } from 'react';
import { PageState } from '../../app/PageState';
import { useRequest } from '../../data/useRequest';
import { IconButton, SectionHeader, Skeleton, Tooltip } from '../../design/ui';
import { Info } from '../../design/icons';
import { endpoints, type KbLearningAnalytics } from '../../services/api';
import '../insights/insights.css';

/**
 * Learning analytics for Weekly Review and Analytics (P6-INT-3, P6-29 contract).
 *
 * Every metric shows its definition from the server: on hover and on keyboard
 * focus of its info button. A failed or missing route is an error with Retry,
 * never an empty panel. Ratios show as percentages here; exam readiness stays buckets-only.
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

const MetricRow = ({ label, definition, children }: { label: string; definition: string; children: ReactNode }) => (
  <div className="ig-metric">
    <dt className="ig-metric-label">
      {label}
      <Tooltip content={definition} delay={0}>
        <IconButton aria-label={`About ${label}`} size="sm">
          <Info size={14} aria-hidden="true" />
        </IconButton>
      </Tooltip>
    </dt>
    <dd className="ig-metric-value">{children}</dd>
  </div>
);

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
          <strong className="ig-num">{pct(r.value)}</strong>
          <span> · {r.items_reviewed ?? 0} of {r.items_due ?? 0} items</span>
        </>
      );
    }
    case 'practice_accuracy': {
      const p = m.practice_accuracy;
      if (p.value == null) return NONE;
      return (
        <>
          <strong className="ig-num">{pct(p.value)}</strong>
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
          <strong className="ig-num">{pct(p.value)}</strong>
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

const Loading = (
  <div className="ig-card">
    <Skeleton height="1rem" width="40%" /><Skeleton height="1rem" /><Skeleton height="1rem" width="85%" /><Skeleton height="1rem" width="70%" />
  </div>
);

export const LearningAnalyticsPanel = () => {
  const request = useRequest<KbLearningAnalytics>(['kb', 'learning-analytics'], () => endpoints.kb.learningAnalytics.get());
  const keys = Object.keys(LABELS) as (keyof Metrics)[];
  return (
    <section className="ig-section" aria-label="Learning analytics">
      <PageState request={request} what="learning analytics" skeleton={Loading} isEmpty={() => false}>
        {(data) => (
          <>
            <SectionHeader
              title="Learning analytics"
              description={`Last ${data.window_days} days. Observed evidence only. Not counted: ${data.excluded.join(', ')}.`}
            />
            <dl className="ig-card ig-metrics">
              {keys.map((k) => (
                <MetricRow key={k} label={LABELS[k]} definition={data.metrics[k].definition}>
                  {valueFor(k, data.metrics, data.window_days)}
                </MetricRow>
              ))}
            </dl>
          </>
        )}
      </PageState>
    </section>
  );
};
