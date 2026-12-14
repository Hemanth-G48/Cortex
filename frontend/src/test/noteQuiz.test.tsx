import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Quiz } from '../pages/Quiz';
import { endpoints } from '../services/api';
import { api } from '../services/api/core';

vi.mock('../services/api', () => ({
  endpoints: {
    notes: { list: vi.fn().mockResolvedValue([]) },
    ai: {
      health: vi.fn().mockResolvedValue({ available: false, model: null }),
      quiz: vi.fn().mockResolvedValue({ questions: [] }),
    },
    quizzes: {
      history: vi.fn().mockResolvedValue([]),
      historyCreate: vi.fn().mockResolvedValue(null),
      attempt: vi.fn(),
    },
    kb: { stats: vi.fn().mockResolvedValue({ document_count: 0 }) },
  },
}));

vi.mock('../services/api/core', () => ({
  api: { get: vi.fn() },
}));

const LOADED_QUIZ = {
  id: 7,
  unit_id: null,
  difficulty: 'easy',
  created_at: '2026-01-01T00:00:00',
  questions: [
    {
      question: 'What do plants do with sunlight?',
      options: [
        'Convert it to chemical energy',
        'Store it as heat',
        'Reflect it to the sky',
        'Emit it as oxygen',
      ],
      correct_index: 0,
      explanation:
        'Photosynthesis stores light energy. Source: "Plants convert sunlight into chemical energy"',
      evidence: 'Plants convert sunlight into chemical energy',
    },
  ],
};

describe('Quiz page with ?id (reading quiz)', () => {
  it('loads the quiz by id and submits an attempt', async () => {
    vi.mocked(api.get).mockResolvedValue(LOADED_QUIZ);
    vi.mocked(endpoints.quizzes.attempt).mockResolvedValue({
      score: 1,
      total: 1,
      percentage: 100,
      xp_awarded: 10,
      results: [
        {
          question_index: 0,
          selected: 0,
          correct: true,
          correct_index: 0,
          explanation:
            'Photosynthesis stores light energy. Source: "Plants convert sunlight into chemical energy"',
        },
      ],
    } as never);

    render(
      <MemoryRouter initialEntries={['/quiz?id=7']}>
        <Quiz />
      </MemoryRouter>,
    );

    expect(await screen.findByText('What do plants do with sunlight?')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/quizzes/7');

    fireEvent.click(
      screen.getByRole('radio', { name: /Convert it to chemical energy/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Submit Quiz' }));

    await waitFor(() =>
      expect(endpoints.quizzes.attempt).toHaveBeenCalledWith(7, [0]),
    );
    expect(await screen.findByText(/You scored 1 \/ 1/)).toBeInTheDocument();
    expect(screen.getByText(/Source: "Plants convert sunlight/)).toBeInTheDocument();
  });
});
