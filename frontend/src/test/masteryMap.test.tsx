import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MasteryMap } from '../components/shared/mastery/MasteryMap';
import { endpoints } from '../services/api';

// Assumed contract (see W4_TEST_PLAN.md): the overview payload of
// GET /api/kb/mastery/overview and the override calls on endpoints.kb.mastery.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      mastery: {
        overview: vi.fn(),
        override: vi.fn(),
        clearOverride: vi.fn(),
      },
    },
  },
}));

const overviewPayload = {
  items: [
    {
      topic_id: 1,
      topic_name: 'Paging',
      subject_id: 7,
      knowledge_type: 'memory',
      stage: 'completed',
      mastery_score: 0.95,
      classification: 'strong',
      evidence_count: 12,
      gate: { threshold: 0.9, cleared: true, missing: [] },
      override: null,
    },
    {
      topic_id: 2,
      topic_name: 'Scheduling',
      subject_id: 7,
      knowledge_type: 'procedure',
      stage: 'practice',
      mastery_score: 0.42,
      classification: 'medium',
      evidence_count: 2,
      gate: { threshold: 0.9, cleared: false, missing: ['more independent evidence'] },
      override: null,
    },
    {
      topic_id: 3,
      topic_name: 'Deadlocks',
      subject_id: 7,
      knowledge_type: 'concept',
      stage: 'explain',
      mastery_score: 0,
      classification: 'unknown',
      evidence_count: 0,
      gate: { threshold: null, cleared: false, missing: ['qualitative pass'] },
      override: { action: 'defer', reason: 'exam later', defer_until: '2027-01-10' },
    },
  ],
};

const mastery = endpoints.kb.mastery as unknown as {
  overview: ReturnType<typeof vi.fn>;
  override: ReturnType<typeof vi.fn>;
  clearOverride: ReturnType<typeof vi.fn>;
};

describe('MasteryMap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mastery.overview.mockResolvedValue(overviewPayload);
    mastery.override.mockResolvedValue({ ok: true, topic_id: 2, stage: 'completed' });
    mastery.clearOverride.mockResolvedValue({ ok: true, topic_id: 3 });
  });

  it('loads the overview for the subject and lists every topic', async () => {
    render(<MasteryMap subjectId={7} />);

    expect(await screen.findByText('Paging')).toBeInTheDocument();
    expect(screen.getByText('Scheduling')).toBeInTheDocument();
    expect(screen.getByText('Deadlocks')).toBeInTheDocument();
    expect(mastery.overview).toHaveBeenCalledWith(expect.objectContaining({ subject_id: 7 }));
  });

  it('marks an uncleared topic as mastered through the override endpoint, then reloads', async () => {
    render(<MasteryMap subjectId={7} />);
    await screen.findByText('Scheduling');

    fireEvent.click(screen.getByRole('button', { name: /mark.*mastered/i }));

    await waitFor(() =>
      expect(mastery.override).toHaveBeenCalledWith(
        2,
        expect.objectContaining({ action: 'master', reason: expect.any(String) }),
      ),
    );
    await waitFor(() => expect(mastery.overview).toHaveBeenCalledTimes(2));
  });

  it('removes an existing override through clearOverride', async () => {
    render(<MasteryMap subjectId={7} />);
    await screen.findByText('Deadlocks');

    fireEvent.click(screen.getByRole('button', { name: /remove override|clear override/i }));

    await waitFor(() => expect(mastery.clearOverride).toHaveBeenCalledWith(3));
  });

  it('shows an error with a retry when the overview fails, and retries on click', async () => {
    mastery.overview.mockRejectedValueOnce(new Error('API 500: boom'));
    render(<MasteryMap subjectId={7} />);

    expect(await screen.findByText(/failed|error|went wrong/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));

    expect(await screen.findByText('Paging')).toBeInTheDocument();
    expect(mastery.overview).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state when the subject has no topics', async () => {
    mastery.overview.mockResolvedValueOnce({ items: [] });
    render(<MasteryMap subjectId={7} />);

    expect(await screen.findByText(/no topics/i)).toBeInTheDocument();
  });

  it('gives the Defer and Mark mastered buttons the shared button style', async () => {
    vi.mocked(endpoints.kb.mastery.overview).mockResolvedValue(overviewPayload as never);
    render(<MasteryMap subjectId={7} />);
    await screen.findAllByRole('button', { name: 'Defer' });
    for (const b of screen.getAllByRole('button', { name: /^(Defer|Mark mastered)$/ })) expect(b).toHaveClass('ds-btn');
  });
});
