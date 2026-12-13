import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Practice } from '../pages/Practice';

// Bug 4: a multiple-choice answer was graded against a vault search snippet;
// with AI off the offline grader compares answer == snippet, so a correct
// stored-option answer is always marked wrong. MCQ must grade against the
// stored option (q.answer), not the snippet.
const { mcq } = vi.hoisted(() => ({
  mcq: {
    id: 1,
    topic_id: 7,
    question: 'Which organelle produces ATP?',
    options: ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi body'],
    answer: 'Mitochondria',
    difficulty: 'E',
    bloom_level: 'remember',
    status: 'approved',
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
        questions: vi.fn().mockResolvedValue({ items: [mcq] }),
        session: vi.fn().mockResolvedValue({
          session: { tier: 'E', streak: 0, reason: 'start' },
          question: mcq,
        }),
        answer: vi.fn().mockResolvedValue({
          tier: 'E',
          streak: 1,
          tier_moved: false,
          accuracy_at_tier: 1,
        }),
      },
      search: {
        run: vi.fn().mockResolvedValue({
          items: [{ snippet: 'The mitochondria is the powerhouse of the cell...' }],
        }),
      },
    },
    ai: {
      // Offline (AI off) grader: exact normalized equality, like the real
      // backend fallback in demo_grade_answer.
      gradeAnswer: vi.fn(
        async ({ expected, answer }: { expected: string; answer: string }) => ({
          correct: expected.trim().toLowerCase() === answer.trim().toLowerCase(),
          explanation: 'offline',
          ai_used: false,
        }),
      ),
    },
  },
}));

describe('Practice MCQ grading (AI off)', () => {
  it('grades a correct stored-option answer against the stored option, not the vault snippet', async () => {
    render(<Practice />);
    // Open the adaptive tab and start a session (wait until topics loaded so
    // the start button enables).
    fireEvent.click(screen.getByRole('button', { name: /Adaptive/i }));
    const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);
    // Pick the correct option and grade from vault.
    fireEvent.click(await screen.findByRole('button', { name: /Mitochondria/i }));
    fireEvent.click(screen.getByRole('button', { name: /Grade from vault/i }));

    // gradeFromVault clears the question (checkAnswer) right after setting
    // the note, so the note unmounts quickly. The durable evidence is the
    // `expected` the grader was called with: it must be the stored option
    // ("Mitochondria"), not the vault snippet. On the old code the snippet
    // fails the offline equality grader, so a correct answer reads wrong.
    const { endpoints } = await import('../services/api');
    await waitFor(() => {
      expect(vi.mocked(endpoints.ai.gradeAnswer)).toHaveBeenCalled();
    });
    const call = vi.mocked(endpoints.ai.gradeAnswer).mock.calls[0][0] as {
      expected: string;
      answer: string;
    };
    expect(call.expected).toBe('Mitochondria');
    expect(call.answer).toBe('Mitochondria');
  });
});
