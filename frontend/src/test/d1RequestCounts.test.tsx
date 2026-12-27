import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Dashboard } from '../pages/Dashboard';
import { Today } from '../pages/Today';
import { endpoints, dailyScheduleApi } from '../services/api';
import type { TodayOverview } from '../services/api';

// FE-D1 regression: the Overview and My Day screens load each source ONCE, even when both are mounted and
// share a source (the My Day payload feeds both). A re-render must never refetch. Overview first load <= 25 GETs.
vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { list: vi.fn() },
    assignments: { list: vi.fn() },
    exams: { list: vi.fn() },
    analytics: { summary: vi.fn() },
    habits: { today: vi.fn() },
    kb: {
      today: { overview: vi.fn() },
      weeklyReview: { overview: vi.fn() },
      recommend: { next: vi.fn() },
    },
  },
  dailyScheduleApi: { list: vi.fn(), toggle: vi.fn() },
  dayApi: { plan: vi.fn(), review: vi.fn() },
}));

vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => <div>braindump</div> }));
vi.mock('../components/taskmanager/RemindersList', () => ({ RemindersList: () => <div>reminders</div> }));
vi.mock('../components/dashboard/EnrollmentBadge', () => ({ EnrollmentBadge: () => <div>enrollment</div> }));
vi.mock('../components/kb/TodayCaptures', () => ({ TodayCaptures: () => <div>captures</div> }));

const overview: TodayOverview = {
  date: '2026-12-27',
  day_name: 'Sunday',
  morning: { reviews_due: [], next_actions: [], schedule: [], deadlines: [], captured_documents: [] },
  evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: {} as never },
  review: null,
  carry_over: null,
  captured_today_count: 0,
};

const sources = () => [
  endpoints.tasks.list, endpoints.assignments.list, endpoints.exams.list, endpoints.analytics.summary,
  endpoints.habits.today, endpoints.kb.today.overview, endpoints.kb.weeklyReview.overview,
  endpoints.kb.recommend.next, dailyScheduleApi.list,
].map((f) => vi.mocked(f as () => Promise<unknown>));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.tasks.list).mockResolvedValue([]);
  vi.mocked(endpoints.assignments.list).mockResolvedValue([]);
  vi.mocked(endpoints.exams.list).mockResolvedValue([]);
  vi.mocked(endpoints.analytics.summary).mockResolvedValue({ current_streak: 1, weekly_focus_minutes: 10 } as never);
  vi.mocked(endpoints.habits.today).mockResolvedValue([]);
  vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview);
  vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue({ weak_topics: [] } as never);
  vi.mocked(endpoints.kb.recommend.next).mockResolvedValue([] as never);
  vi.mocked(dailyScheduleApi.list).mockResolvedValue([] as never);
});

describe('D1 request counts', () => {
  it('Overview loads every source once and stays within 25 requests', async () => {
    const { rerender } = render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByText(/Open My Day/)).toBeInTheDocument();
    await waitFor(() => expect(endpoints.kb.today.overview).toHaveBeenCalled());
    rerender(<MemoryRouter><Dashboard /></MemoryRouter>);
    await new Promise((r) => setTimeout(r, 50));

    sources().forEach((f) => expect(f.mock.calls.length).toBeLessThanOrEqual(1));
    expect(sources().reduce((n, f) => n + f.mock.calls.length, 0)).toBeLessThanOrEqual(25);
  });

  it('Overview and My Day mounted together share one My Day request', async () => {
    render(
      <MemoryRouter>
        <Dashboard />
        <Today />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByText(/Sunday/).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(endpoints.kb.today.overview).toHaveBeenCalledTimes(1);
  });
});
