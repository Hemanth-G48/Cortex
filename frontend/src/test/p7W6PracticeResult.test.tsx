import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Practice } from '../pages/Practice';
import { endpoints } from '../services/api';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

const Q1 = {
  id: 1, topic_id: 7, topic_name: 'Cells', question: 'First adaptive question?',
  options: ['Alpha', 'Beta'], bloom_level: 'Understand', difficulty: 'M',
};

vi.mock('../services/api', () => ({
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: { list: vi.fn(), topics: { list: vi.fn() } },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0 }),
      practice: {
        questions: vi.fn().mockResolvedValue({ items: [] }),
        session: vi.fn(),
        answer: vi.fn(),
      },
      search: { run: vi.fn().mockResolvedValue({ items: [] }) },
    },
    ai: { gradeAnswer: vi.fn().mockResolvedValue({ correct: true, explanation: 'ok', ai_used: false }) },
  },
}));

beforeEach(() => {
    resetPracticeSessions();
  window.history.replaceState({}, '', '/');
  vi.clearAllMocks();
  vi.mocked(endpoints.subjects.list).mockResolvedValue({
    items: [{ id: 3, status: 'confirmed', parsed: { title: 'Biology' } }],
  } as never);
  vi.mocked(endpoints.subjects.topics.list).mockResolvedValue({
    items: [{ id: 7, name: 'Cells', status: 'confirmed' }],
  } as never);
  vi.mocked(endpoints.kb.practice.session).mockResolvedValue({
    session: { topic_id: 7, tier: 'M', reason: 'x', available_tiers: ['E', 'M', 'H'], streak: 0 },
    question: { id: Q1.id, topic_id: 7, topic_name: 'Cells', question: Q1.question, options: Q1.options, bloom_level: Q1.bloom_level, difficulty: Q1.difficulty },
    interaction_id: 10,
  } as never);
  vi.mocked(endpoints.kb.practice.answer).mockResolvedValue({
    interaction_id: 10, status: 'answered', verdict: 'correct', verdict_source: 'deterministic',
    feedback: '', correct_answer: 'Alpha', explanation: 'Because.', topic_id: 7, tier: 'M',
    streak: 1, tier_moved: false, accuracy_at_tier: 1,
  } as never);
});

describe('Practice result (P7 W6)', () => {
  it('p7_practice_result_links_topic', async () => {
    render(<MemoryRouter><Practice /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: /Adaptive/i }));
    const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);
    await screen.findByText(Q1.question);
    fireEvent.click(screen.getByRole('button', { name: /^A\. Alpha$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit answer/i }));
    await screen.findByText(/Recorded — accuracy at this tier/);
    expect(screen.getByText(/Open subject/i).closest('a')).toHaveAttribute('href', '/subjects/3');
  });
});
