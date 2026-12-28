import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Interview } from '../pages/Interview';
import { ConfirmProvider } from '../design/ui';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      interview: { start: vi.fn(), answer: vi.fn(), finish: vi.fn() },
    },
  },
}));

const session = {
  id: 5,
  skill: 'Databases & SQL',
  level: 'intermediate',
  questions: [{ question: 'What is an index?' }],
  answers: {},
  total_score: 0,
  status: 'in_progress',
  created_at: null,
};

const startSession = async () => {
  vi.mocked(endpoints.kb.interview.start).mockResolvedValue({ session } as never);
  fireEvent.change(screen.getByPlaceholderText(/Machine Learning Foundations/), { target: { value: 'Databases & SQL' } });
  fireEvent.click(screen.getByRole('button', { name: /Start interview/ }));
  await screen.findByText('What is an index?');
};

describe('FN-22 Interview quit and finish', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPracticeSessions();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_interview_quit_requires_confirm', async () => {
    render(<ConfirmProvider><Interview /></ConfirmProvider>);
    await startSession();

    // Quit asks first (a dialog, not window.confirm); declining keeps the answers on screen.
    fireEvent.click(screen.getByRole('button', { name: /Quit/ }));
    expect(await screen.findByRole('dialog', { name: /Quit this interview/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('What is an index?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Quit/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Quit interview' }));
    expect(await screen.findByRole('button', { name: /Start interview/ })).toBeInTheDocument();
  });

  it('p7_interview_finish_failure_visible', async () => {
    vi.mocked(endpoints.kb.interview.answer).mockResolvedValue({
      index: 0, score: 7, strengths: [], misconceptions: [], action_items: [], ai_used: false,
    });
    vi.mocked(endpoints.kb.interview.finish).mockRejectedValueOnce(new Error('Scoring unavailable'));
    render(<ConfirmProvider><Interview /></ConfirmProvider>);
    await startSession();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'An index speeds up lookups.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));
    // Last question graded: Finish is the only path forward.
    fireEvent.click(await screen.findByRole('button', { name: /Finish interview/ }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Scoring unavailable'));
    expect(screen.getByRole('button', { name: /Finish interview/ })).toBeEnabled();
  });
});
