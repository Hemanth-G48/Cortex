import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WeeklyReview } from '../pages/WeeklyReview';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      weeklyReview: {
        overview: vi.fn(),
        generateReflection: vi.fn(),
        confirmGoal: vi.fn(),
      },
    },
    weeklyReset: { run: vi.fn() },
  },
}));

// This file is about the review's own errors; the analytics panel has its own tests (and its own error alert).
vi.mock('../components/analytics/LearningAnalyticsPanel', () => ({ LearningAnalyticsPanel: () => null }));

const data = {
  week_label: 'Dec 21 – Dec 27',
  activity: {
    captures_count: 3, sessions_done: 2, focus_minutes: 50, pomodoro_count: 2, learning_events: 4,
    captures: [],
  },
  reflection: null,
  derived_goals: [],
  goals: [],
  weak_topics: [],
  weekly_quests: [],
} as never;

const renderPage = () =>
  render(
    <MemoryRouter>
      <WeeklyReview />
    </MemoryRouter>,
  );

describe('FN-21 WeeklyReview errors and reset control', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_weekly_review_failed_load_has_retry', async () => {
    vi.mocked(endpoints.kb.weeklyReview.overview)
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce(data);
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load your weekly review/);
    // No zeroed cards pretending the week was empty.
    expect(screen.queryByText('1 · This week')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('1 · This week')).toBeInTheDocument();
    expect(endpoints.kb.weeklyReview.overview).toHaveBeenCalledTimes(2);
  });

  it('p7_weekly_reset_control_calls_endpoint', async () => {
    vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue(data);
    vi.mocked(endpoints.weeklyReset.run).mockResolvedValue({ message: 'Weekly quests created' });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Run weekly reset/ }));

    await waitFor(() => expect(endpoints.weeklyReset.run).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Weekly quests created')).toBeInTheDocument();
  });

  it('p7_weekly_review_action_error_uses_error_style', async () => {
    vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue(data);
    vi.mocked(endpoints.kb.weeklyReview.generateReflection).mockRejectedValue(new Error('AI offline'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Generate reflection/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('AI offline');
  });
});
