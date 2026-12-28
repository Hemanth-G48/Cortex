import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Mocks } from '../pages/Mocks';
import { Practice } from '../pages/Practice';
import { api, endpoints } from '../services/api';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

// Payloads mirror backend/tests/test_p6_evidence_labels.py (FIX_G R4-2): an item rejected after it was
// served is scored but does not count toward mastery; the note text is the backend's own.
const UNVERIFIED_NOTE = 'Unverified practice: does not count toward mastery';

const PRACTICE_UNVERIFIED_ANSWER = {
  interaction_id: 10, status: 'answered', verdict: 'correct', verdict_source: 'deterministic',
  feedback: '', correct_answer: 'Alpha', explanation: 'Alpha comes first.', topic_id: 7, tier: 'M',
  streak: 1, tier_moved: false, accuracy_at_tier: 1,
  evidence_status: 'unverified', counts_toward_mastery: false,
  evidence_note: 'This question is no longer approved: the verdict is shown, but the answer is not counted as mastery evidence.',
};

const MOCK_UNVERIFIED_RESULT = {
  attempt_id: 77, mock_test_id: 5, score: 2, total: 2, percentage: 100, late_submission: false,
  per_topic: { '2': { correct: 2, total: 2 } },
  item_evidence: [
    { question_id: 11, evidence_status: 'approved', counts_toward_mastery: true },
    { question_id: 12, evidence_status: 'unverified', counts_toward_mastery: false },
  ],
  unverified_items: 1,
  evidence_note: 'Items marked unverified are not approved questions: they are scored for this attempt but do not count toward mastery.',
};

const Q1 = {
  id: 1, topic_id: 7, topic_name: 'Cells', question: 'First adaptive question?',
  options: ['Alpha', 'Beta'], bloom_level: 'Understand', difficulty: 'M',
};

const mockPaper = () => ({
  id: 5, subject_id: 1, title: 'Midterm Mock', duration_mins: 30, status: 'draft',
  sections: [{ title: 'Section 1', question_ids: [11] }], question_count: 1,
  questions: [{ id: 11, topic_id: 2, question: 'Which option is correct?', options: ['Alpha', 'Beta'], difficulty: 'M' }],
  created_at: null,
});

const attempt = (overrides: Record<string, unknown> = {}) => ({
  id: 77, mock_test_id: 5, started_at: '2026-12-15T10:00:00', finished_at: null,
  score: 0, total: 0, per_topic: {}, answers: {}, remaining_secs: 120, ...overrides,
});

vi.mock('../services/api', () => ({
  api: { post: vi.fn().mockResolvedValue({}) },
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: { list: vi.fn(), topics: { list: vi.fn() } },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0 }),
      practice: { questions: vi.fn().mockResolvedValue({ items: [] }), session: vi.fn(), answer: vi.fn() },
      search: { run: vi.fn().mockResolvedValue({ items: [] }) },
      mocks: {
        list: vi.fn(), build: vi.fn(), start: vi.fn(), submit: vi.fn(),
        attempts: vi.fn().mockResolvedValue({ items: [] }),
      },
    },
    ai: { gradeAnswer: vi.fn().mockResolvedValue({ correct: true, explanation: 'ok', ai_used: false }) },
  },
}));

beforeEach(() => {
    resetPracticeSessions();
  window.history.replaceState({}, '', '/');
  vi.clearAllMocks();
  vi.mocked(endpoints.subjects.list).mockResolvedValue({
    items: [{ id: 1, status: 'confirmed', curriculum_subject_id: 1, parsed: { title: 'Biology' } }],
  } as never);
  vi.mocked(endpoints.subjects.topics.list).mockResolvedValue({
    items: [{ id: 7, name: 'Cells', status: 'confirmed' }],
  } as never);
  vi.mocked(endpoints.kb.mocks.list).mockResolvedValue({ items: [mockPaper()] } as never);
  vi.mocked(endpoints.kb.mocks.attempts).mockResolvedValue({ items: [] } as never);
  vi.mocked(endpoints.kb.practice.questions).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.post).mockResolvedValue({});
  vi.mocked(endpoints.kb.practice.session).mockResolvedValue({
    session: { topic_id: 7, tier: 'M', reason: 'x', available_tiers: ['E', 'M', 'H'], streak: 0 },
    question: { id: Q1.id, topic_id: 7, topic_name: 'Cells', question: Q1.question, options: Q1.options, bloom_level: Q1.bloom_level, difficulty: Q1.difficulty },
    interaction_id: 10,
  } as never);
});

describe('Unverified practice note (FIX_G R4-2 payloads)', () => {
  it('shows the note on a practice verdict that does not count toward mastery', async () => {
    vi.mocked(endpoints.kb.practice.answer).mockResolvedValue(PRACTICE_UNVERIFIED_ANSWER as never);

    render(<MemoryRouter><Practice /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: /Adaptive/i }));
    const startBtn = await screen.findByRole('button', { name: /Start adaptive session/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);
    await screen.findByText(Q1.question);
    fireEvent.click(screen.getByRole('button', { name: /^A\. Alpha$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit answer/i }));

    expect(await screen.findByText(UNVERIFIED_NOTE)).toBeInTheDocument();
  });

  it('shows the note on a mock result when some items do not count toward mastery', async () => {
    vi.mocked(endpoints.kb.mocks.start).mockResolvedValue({ attempt: attempt({ remaining_secs: 1 }) } as never);
    vi.mocked(endpoints.kb.mocks.submit).mockResolvedValueOnce(MOCK_UNVERIFIED_RESULT as never);

    render(<MemoryRouter><Mocks /></MemoryRouter>);
    const startBtn = await screen.findByRole('button', { name: /Start/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);

    // The countdown auto-submits the paper, so the result appears after about a second.
    expect(await screen.findByText(UNVERIFIED_NOTE, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText('2 / 2 correct')).toBeInTheDocument();
  });
});
