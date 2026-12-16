import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MasteryMap } from '../components/mastery/MasteryMap';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      masteryOverview: vi.fn(),
      setMasteryOverride: vi.fn(),
      clearMasteryOverride: vi.fn(),
      setKnowledgeType: vi.fn(),
    },
  },
}));

const topic = (overrides: Record<string, unknown> = {}) => ({
  topic_id: 1,
  name: 'Parsing',
  subject_id: 7,
  knowledge_type: 'concept',
  threshold: 0.75,
  score: 0.4,
  n_raw: 1,
  n_days: 1,
  evidence_ok: false,
  cleared: false,
  cleared_by: null,
  override: null,
  deferred: false,
  stage: 'explain',
  next_action: 'teach',
  reason: '1 observed result(s) on 1 day(s); needs 3 on 2 days.',
  prereq_unmet_ids: [],
  ...overrides,
});

const overview = (topics: unknown[], extra: Record<string, unknown> = {}) => ({
  summary: {
    total: topics.length,
    cleared: 0,
    deferred: 0,
    by_stage: { diagnostic: 0, explain: 1, practice: 0, review: 0, completed: 0 },
  },
  next_objective: { topic_id: 1, name: 'Parsing', stage: 'explain', next_action: 'teach' },
  topics,
  ...extra,
});

describe('MasteryMap (GAP-01)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the summary, the next objective and each stage', async () => {
    vi.mocked(endpoints.kb.masteryOverview).mockResolvedValue(overview([topic()]) as never);
    render(<MasteryMap subjectId={7} />);

    expect(await screen.findByText('Mastery map')).toBeInTheDocument();
    expect(screen.getByText('0 of 1 objectives cleared')).toBeInTheDocument();
    expect(screen.getByText(/Building evidence/)).toBeInTheDocument();
    expect(screen.getByText(/Next:/)).toHaveTextContent('Parsing');
    expect(endpoints.kb.masteryOverview).toHaveBeenCalledWith(7);
  });

  it('marks an objective mastered through the override endpoint and reloads', async () => {
    vi.mocked(endpoints.kb.masteryOverview)
      .mockResolvedValueOnce(overview([topic()]) as never)
      .mockResolvedValueOnce(overview([topic({ cleared: true, override: 'override', stage: 'completed', cleared_by: 'override' })]) as never);
    vi.mocked(endpoints.kb.setMasteryOverride).mockResolvedValue({} as never);

    render(<MasteryMap subjectId={7} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark mastered' }));

    await waitFor(() => expect(endpoints.kb.setMasteryOverride).toHaveBeenCalledWith(1, 'override'));
    expect(await screen.findByText(/Mastered/)).toBeInTheDocument();
  });

  it('sends a knowledge-type change', async () => {
    vi.mocked(endpoints.kb.masteryOverview).mockResolvedValue(overview([topic()]) as never);
    vi.mocked(endpoints.kb.setKnowledgeType).mockResolvedValue({} as never);

    render(<MasteryMap subjectId={7} />);
    const select = await screen.findByRole('combobox');
    fireEvent.change(select, { target: { value: 'memory' } });

    await waitFor(() => expect(endpoints.kb.setKnowledgeType).toHaveBeenCalledWith(1, 'memory'));
  });

  it('offers resume instead of mark-mastered for a deferred objective', async () => {
    vi.mocked(endpoints.kb.masteryOverview).mockResolvedValue(
      overview([topic({ override: 'defer', deferred: true })], { next_objective: null }) as never,
    );
    vi.mocked(endpoints.kb.clearMasteryOverride).mockResolvedValue({} as never);

    render(<MasteryMap subjectId={7} />);
    expect(await screen.findByText(/· deferred/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark mastered' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(endpoints.kb.clearMasteryOverride).toHaveBeenCalledWith(1));
  });

  it('shows an alert when the overview cannot load', async () => {
    vi.mocked(endpoints.kb.masteryOverview).mockRejectedValue(new Error('API 500: boom'));
    render(<MasteryMap subjectId={7} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('API 500: boom');
  });
});
