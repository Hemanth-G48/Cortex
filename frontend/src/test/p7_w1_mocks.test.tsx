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
  questions: [{ id: 11, topic_id: 2, question: 'Which option is correct?', options: ['Alpha', 'Beta'], difficulty: 'M' }],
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
    subjects: { list: vi.fn(), topics: { list: vi.fn() } },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0 }),
      practice: { questions: vi.fn().mockResolvedValue({ items: [] }) },
      mocks: {
        list: vi.fn(),
        build: vi.fn(),
        start: vi.fn(),
        submit: vi.fn(),
        attempts: vi.fn().mockResolvedValue({ items: [] }),
      },
    },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Mocks />
    </MemoryRouter>,
  );

beforeEach(() => {
    resetPracticeSessions();
  vi.clearAllMocks();
  vi.mocked(endpoints.subjects.list).mockResolvedValue({
    items: [{ id: 1, status: 'confirmed', curriculum_subject_id: 1, parsed: { title: 'Biology' } }],
  } as never);
  vi.mocked(endpoints.kb.mocks.list).mockResolvedValue({ items: [mockPaper()] } as never);
  vi.mocked(endpoints.kb.mocks.start).mockResolvedValue({ attempt: attempt({ remaining_secs: 1 }) } as never);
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
  vi.mocked(endpoints.subjects.topics.list).mockResolvedValue({
    items: [{ id: 2, name: 'Cell division' }],
  } as never);
  vi.mocked(api.post).mockResolvedValue({});
});

describe('FN-23 Mocks inputs and topic labels', () => {
  it('p7_mock_numeric_inputs_reject_blank', async () => {
    renderPage();
    const build = await screen.findByRole('button', { name: /Build paper/ });
    await waitFor(() => expect(build).toBeEnabled());

    fireEvent.change(screen.getByLabelText('Questions'), { target: { value: '' } });
    fireEvent.click(build);

    expect(await screen.findByRole('alert')).toHaveTextContent('Questions must be a whole number from 3 to 50.');
    expect(endpoints.kb.mocks.build).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Questions'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Build paper/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Minutes must be a whole number from 5 to 240.');
    expect(endpoints.kb.mocks.build).not.toHaveBeenCalled();
  });

  it('p7_mock_topic_shows_name_not_id', async () => {
    renderPage();
    const startBtn = await screen.findByRole('button', { name: /Start/i });
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);

    // remaining_secs is 1, so the attempt auto-submits and shows the per-topic breakdown.
    expect(await screen.findByText('Cell division', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/Topic #2/)).not.toBeInTheDocument();
  });
});
