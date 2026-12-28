import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Quiz } from '../pages/Quiz';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      documents: { list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 }) },
      quizzes: { generate: vi.fn() },
    },
    quizzes: {
      get: vi.fn(),
      history: vi.fn().mockResolvedValue([]),
      attempt: vi.fn(),
    },
    ai: {
      health: vi.fn().mockResolvedValue({ available: false, mode: 'Offline', model: null, models: [] }),
    },
  },
}));

const LOADED_QUIZ = {
  id: 7,
  unit_id: null,
  difficulty: 'easy',
  generation_source: 'ai',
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
  it('loads the grounded quiz by id and submits an attempt', async () => {
    vi.mocked(endpoints.quizzes.get).mockResolvedValue(LOADED_QUIZ as never);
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
    expect(endpoints.quizzes.get).toHaveBeenCalledWith(7);

    fireEvent.click(
      screen.getByRole('radio', { name: /Convert it to chemical energy/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Submit quiz' }));

    await waitFor(() =>
      expect(endpoints.quizzes.attempt).toHaveBeenCalledWith(7, [0]),
    );
    expect(await screen.findByText(/You scored 1 \/ 1/)).toBeInTheDocument();
    expect(screen.getByText(/Source: "Plants convert sunlight/)).toBeInTheDocument();
  });

  it('shows load failures for a missing quiz', async () => {
    vi.mocked(endpoints.quizzes.get).mockRejectedValue(new Error('API 404: Quiz not found'));

    render(
      <MemoryRouter initialEntries={['/quiz?id=404']}>
        <Quiz />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Could not load this quiz')).toBeInTheDocument();
    expect(screen.getByText(/API 404: Quiz not found/)).toBeInTheDocument();
  });
});
