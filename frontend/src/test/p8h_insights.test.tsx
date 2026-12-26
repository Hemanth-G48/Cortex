import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { InsightsSection } from '../components/today/InsightsSection';
import { LearningProgressSection } from '../components/today/LearningProgressSection';
import { endpoints, type IntelContextBundle, type TodayOverview } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    intel: { context: vi.fn() },
    kb: { mastery: vi.fn() },
  },
}));

const section = (over: Record<string, unknown> = {}) => ({
  status: 'empty',
  items: [],
  as_of: null,
  freshness: 'unknown',
  source_refs: [],
  ...over,
});

const bundle = (sources: Record<string, unknown>): IntelContextBundle => ({
  sources: {
    assignments: section(), courses: section(), academic: section(), tasks: section(),
    mastery: section(), activity: section(), notes: section(), preferences: section(),
    history: section(), memory: section(), plan: section(),
    ...sources,
  } as IntelContextBundle['sources'],
});

const renderInsights = () => render(<MemoryRouter><InsightsSection /></MemoryRouter>);

describe('Contextual insights (P8-06 view)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shows freshness labels and conflicts from the backend, with no computed claims', async () => {
    vi.mocked(endpoints.intel.context).mockResolvedValue(bundle({
      assignments: section({
        status: 'ok',
        freshness: 'stale',
        items: [{ source: 'assignments:5', as_of: '2026-11-01T00:00:00', freshness: 'stale', confidence: 'confirmed', label: 'Essay due 2026-12-29', conflicts: ['Due date differs from the exam plan'] }],
      }),
    }));
    renderInsights();

    const row = await screen.findByTestId('insight-assignments');
    expect(within(row).getByText('Assignments')).toBeInTheDocument();
    expect(within(row).getByText('stale')).toBeInTheDocument();
    expect(within(row).getByText(/Essay due 2026-12-29/)).toBeInTheDocument();
    expect(within(row).getByRole('note')).toHaveTextContent('Conflict: Due date differs from the exam plan');
  });

  it('shows an honest empty sentence when every source is empty', async () => {
    vi.mocked(endpoints.intel.context).mockResolvedValue(bundle({}));
    renderInsights();
    expect(await screen.findByText(/No context recorded yet/)).toBeInTheDocument();
  });

  it('links to the learning preferences in Settings', async () => {
    vi.mocked(endpoints.intel.context).mockResolvedValue(bundle({}));
    renderInsights();
    expect(await screen.findByRole('link', { name: /Learning preferences/ })).toHaveAttribute('href', '/settings');
  });

  it('shows the error state with a retry that loads again', async () => {
    vi.mocked(endpoints.intel.context)
      .mockRejectedValueOnce(new Error('API 500: down'))
      .mockResolvedValueOnce(bundle({ notes: section({ status: 'ok', items: [{ source: 'notes:1', as_of: null, freshness: 'unknown', confidence: 'inferred', label: 'Note on SQL', conflicts: [] }] }) }));
    renderInsights();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this section');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Note on SQL/)).toBeInTheDocument();
  });
});

const todayNext = (): TodayOverview['morning']['next_actions'] => [
  {
    topic_id: 1, topic_name: 'Joins', subject_id: 1, score: 0.4, ready: true, blocked_by: [],
    session_length_mins: 25,
    reasons: { readiness: 0, weakness: 0.9, due_reviews: 0, concept_gaps: 0, exam_proximity: 0, subject_coverage: 0 },
    state: 'weak', reason_text: 'Low recent scores',
  } as unknown as TodayOverview['morning']['next_actions'][number],
  {
    topic_id: 2, topic_name: 'Indexes', subject_id: 1, score: 0.9, ready: true, blocked_by: [],
    session_length_mins: 25,
    reasons: { readiness: 1, weakness: 0, due_reviews: 0, concept_gaps: 0, exam_proximity: 0, subject_coverage: 0 },
  } as unknown as TodayOverview['morning']['next_actions'][number],
];

describe('Learning progress and weak topics (P8-05 view)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shows the backend mastery score and only topics with a weakness reason', async () => {
    vi.mocked(endpoints.kb.mastery).mockResolvedValue({ score_pct: 42, topics_total: 6 } as never);
    render(<LearningProgressSection next={todayNext()} />);

    expect(await screen.findByTestId('mastery-score')).toHaveTextContent('Mastery 42% across 6 topics');
    expect(screen.getByText('Joins')).toBeInTheDocument();
    expect(screen.queryByText('Indexes')).not.toBeInTheDocument();
  });

  it('shows the honest empty sentence when nothing is tracked and nothing is weak', async () => {
    vi.mocked(endpoints.kb.mastery).mockResolvedValue({ score_pct: 0, topics_total: 0 } as never);
    render(<LearningProgressSection next={[]} />);
    expect(await screen.findByText(/No topics tracked yet/)).toBeInTheDocument();
  });

  it('shows a loading state while mastery is pending', () => {
    vi.mocked(endpoints.kb.mastery).mockReturnValue(new Promise(() => {}));
    render(<LearningProgressSection next={[]} />);
    expect(screen.getByTestId('today-learning-loading')).toBeInTheDocument();
  });
});
