import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LearningAnalyticsPanel } from '../components/analytics/LearningAnalyticsPanel';
import { endpoints, type KbLearningAnalytics } from '../services/api';

// P6-INT-3: learning analytics on Weekly Review and Analytics. Each metric has its definition on hover and keyboard focus.
vi.mock('../services/api', () => ({
  endpoints: { kb: { learningAnalytics: { get: vi.fn() } } },
}));

const DEF_PRACTICE =
  'Verified practice answers in the last 28 days: correct divided by verified answers. AI-judged answers are excluded.';

const analytics: KbLearningAnalytics = {
  generated_at: '2026-12-25T00:00:00',
  window_days: 28,
  window_start: '2026-11-28',
  excluded: ['page opens', 'study minutes', 'activity counts', 'productivity score'],
  metrics: {
    topic_progress: {
      definition: 'Count of your topics in each learner state, from observed evidence only.',
      unit: 'topics',
      value: { not_assessed: 0, insufficient_evidence: 1, learning: 2, developing: 1, proficient: 0, strong: 1 },
    },
    mastery_trend: {
      definition: 'Observed results per topic per calendar week.',
      unit: 'observed results per topic per week',
      value: [{ topic_id: 1, week_start: '2026-12-21', observed_results: 3 }],
    },
    revision_completion: {
      definition: 'Items with at least one explicit review, divided by items due in the window.',
      unit: 'ratio 0-1, or null', value: 0.5, explicit_reviews: 4, items_reviewed: 2, items_due: 4,
    },
    practice_accuracy: {
      definition: DEF_PRACTICE, unit: 'ratio 0-1, or null', value: 0.75, verified_answers: 8, correct: 6,
    },
    consistency: { definition: 'Distinct calendar days with at least one observed result.', unit: 'days', value: 5 },
    planned_vs_completed: {
      definition: 'Learning tasks created in the window that are marked done, divided by all tasks created in the window.',
      unit: 'ratio 0-1, or null', value: null, scheduled: 0, completed: 0,
    },
    weak_topic_distribution: {
      definition: 'Count of topics in the learning and developing states.', unit: 'topics',
      value: { learning: 2, developing: 1 },
    },
    readiness_evidence: {
      definition: 'Per subject, the number of topics in each exam-readiness bucket.', unit: 'topics per bucket',
      value: [{ subject_id: 1, strong: 1, weak: 2, insufficient_evidence: 1, prerequisite_gaps: 0 }],
    },
  },
};

describe('LearningAnalyticsPanel definitions (P6-INT-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.learningAnalytics.get).mockResolvedValue(analytics);
  });

  it('p7_analytics_shows_definitions: the definition appears on hover and on keyboard focus, and goes away after', async () => {
    render(<LearningAnalyticsPanel />);
    const info = await screen.findByRole('button', { name: 'About Practice accuracy' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(info);
    expect(screen.getByRole('tooltip')).toHaveTextContent(DEF_PRACTICE);
    fireEvent.mouseLeave(info);
    expect(screen.queryByRole('tooltip')).toBeNull();

    info.focus();
    fireEvent.focus(info);
    expect(screen.getByRole('tooltip')).toHaveTextContent(DEF_PRACTICE);
    expect(info).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id);
    fireEvent.blur(info);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows the metric values with a percentage only for ratio metrics', async () => {
    render(<LearningAnalyticsPanel />);
    await waitFor(() => expect(screen.getByText('75%')).toBeInTheDocument());
    expect(screen.getByText(/6 of 8 verified answers correct/)).toBeInTheDocument();
    expect(screen.getByText('No data in this window')).toBeInTheDocument(); // planned_vs_completed is null
  });

  it('hides with a short notice when the analytics route is missing', async () => {
    vi.mocked(endpoints.kb.learningAnalytics.get).mockRejectedValue(new Error('404'));
    render(<LearningAnalyticsPanel />);
    expect(await screen.findByText("Couldn't load learning analytics")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About Practice accuracy' })).toBeNull();
  });
});
