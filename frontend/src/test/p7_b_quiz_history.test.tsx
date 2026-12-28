import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QuizHistory } from '../components/shared/quiz/QuizHistory';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: { quizzes: { history: vi.fn() } },
}));

const attempt = { id: 7, quiz_id: 3, score: 4, total_questions: 5, created_at: null };

describe('QuizHistory load errors (SH-05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_quiz_history_failed_load_shows_error_with_retry', async () => {
    vi.mocked(endpoints.quizzes.history)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([attempt] as never);

    render(<QuizHistory />);

    expect(await screen.findByText(/Couldn't load quiz history/)).toBeInTheDocument();
    expect(screen.queryByText('No quiz attempts yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Quiz #3/)).toBeInTheDocument();
  });
});
