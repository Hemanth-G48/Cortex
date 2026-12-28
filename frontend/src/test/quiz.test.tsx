import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Quiz } from '../pages/Quiz';
import { endpoints } from '../services/api';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

const QUIZ = {
  id: 21,
  unit_id: null,
  difficulty: 'medium',
  generation_source: 'ai',
  created_at: '2026-01-01T00:00:00',
  questions: [
    { question: 'What is 2+2?', options: ['3', '4', '5', '6'], correct_index: 1, explanation: '' },
    { question: 'What is the capital of France?', options: ['Berlin', 'Madrid', 'Paris', 'Rome'], correct_index: 2, explanation: '' },
  ],
};

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      documents: { list: vi.fn() },
      quizzes: { generate: vi.fn(), sourceDocument: vi.fn() },
    },
    quizzes: {
      get: vi.fn(),
      history: vi.fn(),
      attempt: vi.fn(),
    },
    ai: { health: vi.fn() },
  },
}));

describe('Quiz page grounded flow', () => {
  beforeEach(() => {
    resetPracticeSessions();
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.documents.list).mockResolvedValue({
      items: [
        {
          id: 5,
          title: 'Biology Notes',
          path_rel: 'notes/biology.md',
          status: 'unchanged',
          doc_type: 'md',
        },
      ],
      total: 1,
      page: 1,
      page_size: 50,
    } as never);
    vi.mocked(endpoints.ai.health).mockResolvedValue({
      available: true,
      mode: 'Local',
      model: 'local-model',
      models: ['local-model'],
    } as never);
    vi.mocked(endpoints.quizzes.history).mockResolvedValue([]);
    vi.mocked(endpoints.kb.quizzes.generate).mockResolvedValue({ ...QUIZ } as never);
    vi.mocked(endpoints.kb.quizzes.sourceDocument).mockResolvedValue({ id: 5, title: 'Cell biology notes' } as never);
    vi.mocked(endpoints.quizzes.get).mockResolvedValue(QUIZ as never);
    vi.mocked(endpoints.quizzes.attempt).mockResolvedValue({
      score: 2,
      total: 2,
      percentage: 100,
      xp_awarded: 20,
      results: [
        { question_index: 0, selected: 1, correct: true, correct_index: 1, explanation: '' },
        { question_index: 1, selected: 2, correct: true, correct_index: 2, explanation: '' },
      ],
    } as never);
  });

  it('generates from the selected KB document and submits the attempt', async () => {
    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );
    expect(screen.getByText('Quiz generator')).toBeInTheDocument();

    const select = await screen.findByLabelText('Choose a note or document');
    fireEvent.change(select, { target: { value: '5' } });
    fireEvent.click(screen.getByText('Start quiz'));

    await waitFor(() => expect(screen.getByText('What is 2+2?')).toBeInTheDocument());
    expect(endpoints.kb.quizzes.generate).toHaveBeenCalledWith(5, 10, 'medium');
    expect(endpoints.quizzes.get).toHaveBeenCalledWith(21);
    // GAP-07: the page names the note the quiz was generated from.
    expect(screen.getByText(/From note:/)).toHaveTextContent('Cell biology notes');

    fireEvent.click(screen.getByRole('radio', { name: /Option B: 4/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('radio', { name: /Option C: Paris/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit quiz' }));

    await waitFor(() =>
      expect(endpoints.quizzes.attempt).toHaveBeenCalledWith(21, [1, 2]),
    );
    expect(await screen.findByText(/You scored 2 \/ 2/)).toBeInTheDocument();
    expect(endpoints.quizzes.history).toHaveBeenCalled();
  });

  it('still runs the quiz when the provenance call throws', async () => {
    // GAP-07 provenance is best-effort: a missing or failing lookup must not block the quiz.
    vi.mocked(endpoints.kb.quizzes.sourceDocument).mockImplementationOnce(() => {
      throw new Error('provenance unavailable');
    });
    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );

    const select = await screen.findByLabelText('Choose a note or document');
    fireEvent.change(select, { target: { value: '5' } });
    fireEvent.click(screen.getByText('Start quiz'));

    await waitFor(() => expect(screen.getByText('What is 2+2?')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/From note:/)).toBeNull();
  });

  it('requires a KB document and never calls the ungrounded AI quiz endpoint', async () => {
    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );
    await screen.findByLabelText('Choose a note or document');
    fireEvent.click(screen.getByText('Start quiz'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a note or document from your Second Brain',
    );
    expect(endpoints.kb.quizzes.generate).not.toHaveBeenCalled();
  });

  it('labels an AI-disabled demo quiz', async () => {
    vi.mocked(endpoints.quizzes.get).mockResolvedValue({
      ...QUIZ,
      generation_source: 'demo',
    } as never);

    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText('Choose a note or document'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByText('Start quiz'));

    expect(await screen.findByText(/Demo quiz/)).toBeInTheDocument();
    expect(screen.getByText('What is 2+2?')).toBeInTheDocument();
  });

  it('surfaces generation failures instead of showing an empty quiz', async () => {
    vi.mocked(endpoints.kb.quizzes.generate).mockRejectedValue(
      new Error('API 503: Quiz generation failed — no quiz was saved. Try again.'),
    );

    render(
      <MemoryRouter>
        <Quiz />
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText('Choose a note or document'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByText('Start quiz'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Quiz generation failed — no quiz was saved',
    );
    expect(screen.queryByText('What is 2+2?')).not.toBeInTheDocument();
    expect(screen.getByText('Quiz generator')).toBeInTheDocument();
  });
});
