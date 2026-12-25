import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Quiz } from '../pages/Quiz';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      documents: { list: vi.fn() },
      quizzes: { generate: vi.fn(), sourceDocument: vi.fn() },
    },
    quizzes: { get: vi.fn(), history: vi.fn(), attempt: vi.fn() },
    ai: { health: vi.fn() },
  },
}));

describe('FN-30 Quiz history scores', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.documents.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 } as never);
    vi.mocked(endpoints.ai.health).mockResolvedValue({ available: true, mode: 'Local', model: 'm', models: ['m'] } as never);
  });

  it('p7_quiz_unscored_attempt_not_zero', async () => {
    vi.mocked(endpoints.quizzes.history).mockResolvedValue([
      { id: 9, quiz_id: 21, answers: [], score: null, total_questions: 2, created_at: null },
      { id: 8, quiz_id: 21, answers: [1, 2], score: 2, total_questions: 2, created_at: null },
    ] as never);
    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Attempt #9')).toBeInTheDocument();
    // An attempt that was never scored must not read as 0 out of N.
    expect(screen.getByText('Not scored')).toBeInTheDocument();
    expect(screen.queryByText('0/2')).not.toBeInTheDocument();
    expect(screen.getByText('2/2')).toBeInTheDocument();
  });
});
