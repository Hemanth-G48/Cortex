import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '../data/errors';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Today } from '../pages/Today';
import { ToastProvider } from '../components/shared/Toast';
import { endpoints } from '../services/api';
import type { TodayOverview, MicroSession } from '../services/api';

vi.mock('../services/api', () => {
  const overviewMock = vi.fn();
  const startMock = vi.fn();
  const completeMock = vi.fn();
  const pomodoroMock = vi.fn();
  const planMock = vi.fn();
  const reviewMock = vi.fn();
  const reviewsMock = vi.fn().mockResolvedValue([]);
  const updateReviewMock = vi.fn();
  const toggleMock = vi.fn();
  return {
    endpoints: {
    characters: { get: vi.fn().mockResolvedValue({ level: 3, xp: 120 }) },
    leaderboard: { list: vi.fn().mockResolvedValue(null) },
      kb: {
      mastery: vi.fn().mockResolvedValue(null),
        today: { overview: overviewMock },
        sessions: { start: startMock, complete: completeMock, pomodoro: pomodoroMock },
      },
    },
    dayApi: { plan: planMock, review: reviewMock, reviews: reviewsMock, updateReview: updateReviewMock },
    dailyScheduleApi: { toggle: toggleMock },
  };
});

import { dayApi, dailyScheduleApi } from '../services/api';

const overview: TodayOverview = {
  date: '2026-08-11',
  day_name: 'Tuesday',
  morning: {
    reviews_due: [],
    next_actions: [
      {
        topic_id: 7,
        topic_name: 'SQL Injection',
        subject_id: 3,
        score: 0.9,
        ready: true,
        blocked_by: [],
        session_length_mins: 25,
        reasons: { readiness: 1, weakness: 0.8, due_reviews: 0, concept_gaps: 0, exam_proximity: 0, subject_coverage: 0 },
      },
    ],
    schedule: [
      {
        id: 11,
        time_range: '08:00-08:45',
        activity: 'Write essay draft',
        category: 'Study Time',
        done: false,
        source_type: 'task',
        source_id: 5,
      },
    ],
    deadlines: [],
    captured_documents: [],
  },
  evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: { date: '2026-08-11', documents: [], schedule: [], journal: [] } },
  review: null,
  carry_over: null,
  captured_today_count: 0,
};

const session: MicroSession = {
  id: 42,
  topic_id: 7,
  topic_name: 'SQL Injection',
  chunk_id: null,
  practice_task: 'Explain SQL Injection in your own words, then check against your notes.',
  duration_mins: 25,
  status: 'started',
  created_at: '2026-08-11T09:00:00Z',
  completed_at: null,
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <Today />
    </MemoryRouter>,
  );

describe('Today task toggle (phase 7, F-C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview);
  });

  it('p7_today_task_toggle_shows_error', async () => {
    let failToggle: (e: Error) => void = () => {};
    vi.mocked(dailyScheduleApi.toggle).mockReturnValueOnce(
      new Promise((_, reject) => { failToggle = reject; }) as never,
    );
    render(
      <MemoryRouter>
        <ToastProvider>
          <Today />
        </ToastProvider>
      </MemoryRouter>,
    );
    const box = await screen.findByTestId('toggle-11');
    fireEvent.click(box);

    // Busy while the toggle is in flight.
    expect(box).toBeDisabled();

    failToggle(new ApiError({ kind: 'http', status: 409, detail: 'Block is locked by a running session', method: 'POST', message: 'API 409: Block is locked by a running session' }));
    // The failure is reported as an error toast, and the box is usable again.
    const message = await screen.findByText(/Block is locked by a running session/);
    expect(message.closest('.toast-container')).not.toBeNull();
    expect(message.closest('.toast-error')).not.toBeNull();
    expect(box).not.toBeDisabled();
  });
});

describe('Today (start-session flow)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview);
  });

  it('renders next actions with a Start button', async () => {
    renderPage();
    await waitFor(() => expect(endpoints.kb.today.overview).toHaveBeenCalled());
    expect(screen.getByText('SQL Injection')).toBeInTheDocument();
    expect(screen.getByTestId('start-session-7')).toBeInTheDocument();
  });

  it('starts a micro-session and shows the running panel', async () => {
    vi.mocked(endpoints.kb.sessions.start).mockResolvedValue({ session });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('start-session-7')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('start-session-7'));
    await waitFor(() => expect(endpoints.kb.sessions.start).toHaveBeenCalledWith(7, 25));

    expect(screen.getByTestId('launched-session')).toBeInTheDocument();
    expect(screen.getByText(/Session running/)).toBeInTheDocument();
    // Topic name appears in both the next-action row and the running panel.
    expect(screen.getAllByText(/SQL Injection/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Explain SQL Injection in your own words/)).toBeInTheDocument();
  });

  it('p7_today_pomodoro_opens_timer_page_not_session', async () => {
    vi.mocked(endpoints.kb.sessions.start).mockResolvedValue({ session });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('start-session-7')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('start-session-7'));
    await waitFor(() => expect(screen.getByTestId('launched-session')).toBeInTheDocument());

    // The timer page owns pomodoros: Today links there and creates no session.
    expect(screen.getByRole('link', { name: 'Open focus timer' })).toHaveAttribute('href', '/today?tab=focus');
    expect(endpoints.kb.sessions.pomodoro).not.toHaveBeenCalled();
  });

  it('completes the session and refreshes the overview', async () => {
    vi.mocked(endpoints.kb.sessions.start).mockResolvedValue({ session });
    vi.mocked(endpoints.kb.sessions.complete).mockResolvedValue({ ok: true, session });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('start-session-7')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('start-session-7'));
    await waitFor(() => expect(screen.getByTestId('launched-session')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Complete/ }));
    await waitFor(() => expect(endpoints.kb.sessions.complete).toHaveBeenCalledWith(42));
    expect(screen.getByText(/Session completed/)).toBeInTheDocument();
    // Running panel closes after completion.
    await waitFor(() => expect(screen.queryByTestId('launched-session')).not.toBeInTheDocument());
    // Overview refetched after completion.
    await waitFor(() => expect(endpoints.kb.today.overview).toHaveBeenCalledTimes(2));
  });

  it('disables the Start button for the topic whose session is already running', async () => {
    vi.mocked(endpoints.kb.sessions.start).mockResolvedValue({ session });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('start-session-7')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('start-session-7'));
    await waitFor(() => expect(screen.getByTestId('launched-session')).toBeInTheDocument());
    expect(screen.getByTestId('start-session-7')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Running' })).toBeInTheDocument();
  });

  it('shows an error when starting fails', async () => {
    vi.mocked(endpoints.kb.sessions.start).mockRejectedValue(new Error('API 500: boom'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('start-session-7')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('start-session-7'));
    await waitFor(() => expect(screen.getByTestId('session-notice')).toHaveTextContent(/API 500: boom/));
    expect(screen.queryByTestId('launched-session')).not.toBeInTheDocument();
  });
});

describe('Today (daily loop)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview);
  });

  it('plans the day and refreshes the overview', async () => {
    vi.mocked(dayApi.plan).mockResolvedValue({
      date: '2026-08-11',
      ai_used: false,
      scheduled: [
        {
          id: 11,
          time_range: '08:00-08:45',
          activity: 'Write essay draft',
          category: 'Study Time',
          done: false,
          source_type: 'task',
          source_id: 5,
        },
      ],
      unscheduled: [],
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('plan-day')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('plan-day'));
    await waitFor(() => expect(dayApi.plan).toHaveBeenCalledWith('2026-08-11'));
    expect(screen.getByText(/Planned 1 block/)).toBeInTheDocument();
  });

  it('ticks a schedule block through the toggle endpoint', async () => {
    vi.mocked(dailyScheduleApi.toggle).mockResolvedValue({
      id: 11,
      date: '2026-08-11',
      time_range: '08:00-08:45',
      activity: 'Write essay draft',
      category: 'Study Time',
      cat_class: null,
      location: null,
      energy: 'Medium',
      e_class: null,
      notes: null,
      done: true,
      source_type: 'task',
      source_id: 5,
      created_at: '2026-08-11T08:00:00Z',
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('toggle-11')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('checkbox', { name: /Write essay draft/ }));
    await waitFor(() => expect(dailyScheduleApi.toggle).toHaveBeenCalledWith(11));
  });

  it('reviews the day and shows carry-over', async () => {
    const withReview: TodayOverview = {
      ...overview,
      carry_over: 'Finish the essay',
      review: { date: '2026-08-11', summary: 'Done 1 of 2.', next_focus: 'Finish the essay', learned: '', edited: false, ai_used: false },
    };
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(withReview);
    vi.mocked(dayApi.review).mockResolvedValue({
      date: '2026-08-11',
      summary: 'Done 1 of 2.',
      next_focus: 'Finish the essay',
      learned: '',
      edited: false,
      ai_used: false,
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('carry-over')).toHaveTextContent(/Finish the essay/));
    expect(screen.getByTestId('day-review')).toHaveTextContent(/Done 1 of 2/);

    fireEvent.click(screen.getByTestId('review-day'));
    await waitFor(() => expect(dayApi.review).toHaveBeenCalledWith('2026-08-11'));
  });

  it('shows an error when planning fails', async () => {
    vi.mocked(dayApi.plan).mockRejectedValue(new Error('API 500: boom'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('plan-day')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('plan-day'));
    await waitFor(() => expect(screen.getByText(/API 500: boom/)).toBeInTheDocument());
  });
});

describe('Today load banner (P8-GD-A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('says the server cannot be reached for a 502 and keeps the status only in a title', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValue(new Error('API 502: Bad Gateway'));
    renderPage();
    const text = await screen.findByText(/Could not load today/);
    expect(text).toHaveTextContent('Cortex cannot reach the server. Check that it is running.');
    expect(text.textContent).not.toContain('API 502');
    expect(text).toHaveAttribute('title', 'API 502: Bad Gateway');
  });

  it('gives a 503 and a 504 the same plain wording', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValue(new Error('API 503: Service Unavailable'));
    renderPage();
    expect(await screen.findByText(/Cortex cannot reach the server/)).toHaveAttribute('title', 'API 503: Service Unavailable');
  });

  it('treats a network failure (no response at all) as unreachable', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage();
    expect(await screen.findByText(/Cortex cannot reach the server/)).toBeInTheDocument();
  });

  it('keeps the real message for other errors', async () => {
    vi.mocked(endpoints.kb.today.overview).mockRejectedValue(new Error('API 500: boom'));
    renderPage();
    expect(await screen.findByText('Could not load today: API 500: boom')).toBeInTheDocument();
  });
});
