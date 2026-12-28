import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Mocks } from '../pages/Mocks';
import { api, endpoints } from '../services/api';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

const mockPaper = (overrides: Record<string, unknown> = {}) => ({
  id: 5,
  subject_id: 1,
  title: 'Midterm Mock',
  duration_mins: 30,
  status: 'draft',
  sections: [{ title: 'Section 1', question_ids: [11] }],
  question_count: 1,
  questions: [
    {
      id: 11,
      topic_id: 2,
      question: 'Which option is correct?',
      options: ['Alpha', 'Beta'],
      difficulty: 'M',
    },
  ],
  created_at: null,
  ...overrides,
});

const attempt = (overrides: Record<string, unknown> = {}) => ({
  id: 77,
  mock_test_id: 5,
  started_at: '2026-12-15T10:00:00',
  finished_at: null,
  score: 0,
  total: 0,
  per_topic: {},
  answers: {},
  remaining_secs: 120,
  ...overrides,
});

vi.mock('../services/api', () => ({
  api: { post: vi.fn().mockResolvedValue({}) },
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: { list: vi.fn() },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0 }),
      practice: { questions: vi.fn().mockResolvedValue({ items: [] }) },
      mocks: {
        list: vi.fn(),
        build: vi.fn(),
        start: vi.fn(),
        submit: vi.fn(),
        progress: vi.fn().mockResolvedValue({}),
        attempts: vi.fn().mockResolvedValue({ items: [] }),
      },
    },
  },
}));

beforeEach(() => {
    resetPracticeSessions();
  vi.clearAllMocks();
  vi.mocked(endpoints.subjects.list).mockResolvedValue({
    items: [{ id: 1, status: 'confirmed', curriculum_subject_id: 1, parsed: { title: 'Biology' } }],
  } as never);
  vi.mocked(endpoints.kb.mocks.list).mockResolvedValue({ items: [mockPaper()] } as never);
  vi.mocked(endpoints.kb.mocks.start).mockResolvedValue({ attempt: attempt() } as never);
  vi.mocked(endpoints.kb.mocks.submit).mockResolvedValue({
    attempt_id: 77,
    mock_test_id: 5,
    score: 0,
    total: 1,
    percentage: 0,
    late_submission: false,
    per_topic: { '2': { correct: 0, total: 1 } },
  } as never);
  vi.mocked(endpoints.kb.mocks.attempts).mockResolvedValue({ items: [] } as never);
  vi.mocked(endpoints.kb.practice.questions).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.post).mockResolvedValue({});
});

describe('Mocks page lifecycle (M7)', () => {
  it('auto-submits when the countdown expires', async () => {
    vi.mocked(endpoints.kb.mocks.start).mockResolvedValue({
      attempt: attempt({ remaining_secs: 1 }),
    } as never);

    render(
      <MemoryRouter>
        <Mocks />
      </MemoryRouter>,
    );
    const startBtn = await screen.findByRole('button', { name: /Start/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);

    expect(await screen.findByText('Which option is correct?')).toBeInTheDocument();
    await waitFor(
      () => expect(vi.mocked(endpoints.kb.mocks.submit)).toHaveBeenCalledWith(77, {}),
      { timeout: 3000 },
    );
    await waitFor(() => expect(vi.mocked(endpoints.kb.mocks.submit)).toHaveBeenCalledTimes(1));
  });

  it('resumes a saved attempt with its answers and remaining time', async () => {
    const saved = attempt({ answers: { '11': 'Beta' }, remaining_secs: 120 });
    vi.mocked(endpoints.kb.mocks.list).mockResolvedValue({
      items: [mockPaper({ status: 'active', active_attempt: saved })],
    } as never);
    vi.mocked(endpoints.kb.mocks.start).mockResolvedValue({ attempt: saved } as never);

    render(
      <MemoryRouter>
        <Mocks />
      </MemoryRouter>,
    );
    const resumeBtn = await screen.findByRole('button', { name: /Resume/i });
    await waitFor(() => expect((resumeBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(resumeBtn);

    expect(await screen.findByText('Which option is correct?')).toBeInTheDocument();
    expect(screen.getByText(/02:00/)).toBeInTheDocument();

    // The saved answer is restored and submitted with the attempt.
    fireEvent.click(screen.getAllByRole('button', { name: /Submit paper/i })[0]);
    await waitFor(() =>
      expect(vi.mocked(endpoints.kb.mocks.submit)).toHaveBeenCalledWith(77, { 11: 'Beta' }),
    );
  });

  it('persists in-progress answers through the progress endpoint', async () => {
    render(
      <MemoryRouter>
        <Mocks />
      </MemoryRouter>,
    );
    const startBtn = await screen.findByRole('button', { name: /Start/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);

    fireEvent.click(await screen.findByRole('button', { name: /Beta/i }));
    await waitFor(() =>
      expect(vi.mocked(endpoints.kb.mocks.progress)).toHaveBeenCalledWith(77, { 11: 'Beta' }),
    );
  });

  it('filters papers by draft / active / completed via the server', async () => {
    const completed = mockPaper({ id: 9, title: 'Completed Paper', status: 'completed' });
    vi.mocked(endpoints.kb.mocks.list).mockImplementation(async (status?: string) => ({
      items: status === 'completed' ? [completed] : [mockPaper()],
    }) as never);

    render(
      <MemoryRouter>
        <Mocks />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Midterm Mock')).toBeInTheDocument();

    const filter = screen.getByDisplayValue('All papers');
    fireEvent.change(filter, { target: { value: 'completed' } });

    await waitFor(() =>
      expect(vi.mocked(endpoints.kb.mocks.list)).toHaveBeenCalledWith('completed'),
    );
    expect(await screen.findByText('Completed Paper')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Midterm Mock')).not.toBeInTheDocument());
  });
});
