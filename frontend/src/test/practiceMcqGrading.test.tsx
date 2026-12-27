import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Practice } from '../pages/Practice';

// GAP-04: a multiple-choice answer is graded on the server. The served question
// carries no answer key, the page submits the chosen option with its
// interaction_id, and it never grades locally (no vault search, no AI grader).
const { served } = vi.hoisted(() => ({
  served: {
    id: 1,
    topic_id: 7,
    question: 'Which organelle produces ATP?',
    options: ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi body'],
    difficulty: 'E',
    bloom_level: 'remember',
  },
}));

vi.mock('../services/api', () => ({
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: {
      list: vi.fn().mockResolvedValue({
        items: [{ id: 3, status: 'confirmed', parsed: { title: 'Biology' } }],
      }),
      topics: {
        list: vi.fn().mockResolvedValue({
          items: [{ id: 7, name: 'Cells', status: 'confirmed' }],
        }),
      },
    },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0, total_documents: 0 }),
      practice: {
        questions: vi.fn().mockResolvedValue({ items: [] }),
        session: vi.fn().mockResolvedValue({
          session: { topic_id: 7, tier: 'E', streak: 0, reason: 'start', available_tiers: ['E'] },
          question: served,
          interaction_id: 42,
        }),
        answer: vi.fn().mockResolvedValue({
          interaction_id: 42,
          status: 'answered',
          verdict: 'correct',
          verdict_source: 'deterministic',
          feedback: '',
          correct_answer: 'Mitochondria',
          explanation: 'Mitochondria make ATP.',
          topic_id: 7,
          tier: 'E',
          streak: 1,
          tier_moved: false,
          accuracy_at_tier: 1,
        }),
      },
      search: { run: vi.fn() },
    },
    ai: { gradeAnswer: vi.fn() },
  },
}));

describe('Practice MCQ grading is server-side', () => {
  it('submits the chosen option with its interaction id and shows the server verdict', async () => {
    // The result panel links to the subject page, so the page needs a router.
    render(<MemoryRouter><Practice /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: /Adaptive/i }));
    const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);

    fireEvent.click(await screen.findByRole('button', { name: /Mitochondria/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit answer/i }));

    const { endpoints } = await import('../services/api');
    await waitFor(() => expect(vi.mocked(endpoints.kb.practice.answer)).toHaveBeenCalled());
    expect(vi.mocked(endpoints.kb.practice.answer).mock.calls[0][0]).toEqual({
      interaction_id: 42,
      answer: 'Mitochondria',
      idempotency_key: 'q42',
    });
    // No local grading of any kind.
    expect(vi.mocked(endpoints.ai.gradeAnswer)).not.toHaveBeenCalled();
    expect(vi.mocked(endpoints.kb.search.run)).not.toHaveBeenCalled();
    // The verdict and the revealed answer come from the server response.
    expect(await screen.findByText('Correct')).toBeTruthy();
    expect(screen.getByText('Mitochondria', { selector: 'strong' })).toBeTruthy();
  });
});
