import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Practice } from '../pages/Practice';
import { endpoints } from '../services/api';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

const question = (id: number, text: string, topicId = 7) => ({
  id,
  topic_id: topicId,
  topic_name: 'Cells',
  question: text,
  options: ['Alpha', 'Beta'],
  answer: 'Alpha',
  explanation: 'Because.',
  bloom_level: 'Understand',
  difficulty: 'M',
  status: 'approved',
  created_at: null,
});

const Q1 = question(1, 'First adaptive question?');
const Q2 = question(2, 'Second adaptive question?');
const Q3 = question(3, 'Third adaptive question?');

// GAP-04: the served question carries no answer key or explanation.
const sessionPayload = (q: ReturnType<typeof question>) => ({
  session: {
    topic_id: q.topic_id,
    tier: 'M',
    reason: 'started from mastery classification',
    available_tiers: ['E', 'M', 'H'],
    streak: 0,
  },
  question: { id: q.id, topic_id: q.topic_id, topic_name: q.topic_name, question: q.question, options: q.options, bloom_level: q.bloom_level, difficulty: q.difficulty },
  interaction_id: q.id * 10,
});

vi.mock('../services/api', () => ({
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: {
      list: vi.fn(),
      topics: { list: vi.fn() },
    },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0 }),
      practice: {
        questions: vi.fn().mockResolvedValue({ items: [] }),
        session: vi.fn(),
        answer: vi.fn(),
      },
      search: { run: vi.fn().mockResolvedValue({ items: [] }) },
    },
    ai: {
      gradeAnswer: vi.fn().mockResolvedValue({ correct: true, explanation: 'ok', ai_used: false }),
    },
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
  vi.mocked(endpoints.kb.practice.questions).mockResolvedValue({ items: [] } as never);
  vi.mocked(endpoints.kb.practice.answer).mockResolvedValue({
    interaction_id: 10,
    status: 'answered',
    verdict: 'correct',
    verdict_source: 'deterministic',
    feedback: '',
    correct_answer: 'Alpha',
    explanation: 'Because.',
    topic_id: 7,
    tier: 'M',
    streak: 1,
    tier_moved: false,
    accuracy_at_tier: 1,
  } as never);
});

const startSession = async () => {
  fireEvent.click(await screen.findByRole('tab', { name: /Adaptive/i }));
  const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
  await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(startBtn);
};

describe('Practice adaptive session progression (H2)', () => {
  it('advances through the returned next question on Next / New question', async () => {
    const sequence = [Q1, Q2, Q3];
    let call = 0;
    vi.mocked(endpoints.kb.practice.session).mockImplementation(async () => {
      const q = sequence[Math.min(call, sequence.length - 1)];
      call += 1;
      return sessionPayload(q) as never;
    });

    render(
      <MemoryRouter>
        <Practice />
      </MemoryRouter>,
    );
    await startSession();

    expect(await screen.findByText(Q1.question)).toBeInTheDocument();
    expect(vi.mocked(endpoints.kb.practice.session)).toHaveBeenCalledWith(7);

    // Answer on the server, then take the next question from the server.
    fireEvent.click(screen.getByRole('button', { name: /^A\. Alpha$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit answer/i }));
    await waitFor(() => expect(vi.mocked(endpoints.kb.practice.answer)).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: /Next question/i }));
    expect(await screen.findByText(Q2.question)).toBeInTheDocument();
    expect(screen.queryByText(Q1.question)).not.toBeInTheDocument();

    // "New question" advances again without answering.
    fireEvent.click(screen.getByRole('button', { name: /New question/i }));
    expect(await screen.findByText(Q3.question)).toBeInTheDocument();
    expect(screen.queryByText(Q2.question)).not.toBeInTheDocument();
    expect(vi.mocked(endpoints.kb.practice.session)).toHaveBeenCalledTimes(3);
  });

  it('preserves a deep-linked topic from ?topic= (M8)', async () => {
    window.history.replaceState({}, '', '/practice?topic=42');
    vi.mocked(endpoints.kb.practice.session).mockResolvedValue(
      sessionPayload(question(11, 'Deep-linked question?', 42)) as never,
    );

    render(
      <MemoryRouter initialEntries={['/practice?topic=42']}>
        <Practice />
      </MemoryRouter>,
    );

    // The deep link opens the adaptive tab directly.
    const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByDisplayValue('Topic #42')).toBeInTheDocument();

    fireEvent.click(startBtn);
    await waitFor(() =>
      expect(vi.mocked(endpoints.kb.practice.session)).toHaveBeenCalledWith(42),
    );
    expect(await screen.findByText('Deep-linked question?')).toBeInTheDocument();
  });

  it('shows a loading state while the next question loads', async () => {
    let resolveSession: (value: unknown) => void = () => {};
    vi.mocked(endpoints.kb.practice.session).mockReturnValue(
      new Promise((resolve) => {
        resolveSession = resolve;
      }) as never,
    );

    render(
      <MemoryRouter>
        <Practice />
      </MemoryRouter>,
    );
    await startSession();

    const loadingBtn = await screen.findByRole('button', { name: /Starting/i });
    expect((loadingBtn as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolveSession(sessionPayload(Q1));
    });
    expect(await screen.findByText(Q1.question)).toBeInTheDocument();
  });

  it('surfaces session errors and lets the student retry', async () => {
    vi.mocked(endpoints.kb.practice.session).mockRejectedValueOnce(
      new Error('session unavailable'),
    );

    render(
      <MemoryRouter>
        <Practice />
      </MemoryRouter>,
    );
    await startSession();

    expect(await screen.findByText(/session unavailable/i)).toBeInTheDocument();
    const retryBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((retryBtn as HTMLButtonElement).disabled).toBe(false));
  });
});
