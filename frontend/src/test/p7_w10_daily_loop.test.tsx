import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Today } from '../pages/Today';
import { Dashboard } from '../pages/Dashboard';
import { endpoints } from '../services/api';

// P6-INT-4: daily loop keys (P6-30) on Today. Each item renders once, with no duplicate-key warnings.
vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { list: vi.fn().mockResolvedValue([]), update: vi.fn() },
    assignments: { list: vi.fn().mockResolvedValue([]) },
    exams: { list: vi.fn().mockResolvedValue([]) },
    analytics: { summary: vi.fn().mockResolvedValue({ current_streak: 0, weekly_focus_minutes: 0 }) },
    habits: { today: vi.fn().mockResolvedValue([]) },
    kb: {
      today: { overview: vi.fn() },
      weeklyReview: { overview: vi.fn().mockResolvedValue({ weak_topics: [{ topic_id: 11, topic_name: 'Integrals', classification: 'weak', subject_id: 1, score: 0.2 }] }) },
      recommend: { next: vi.fn().mockResolvedValue({ items: [] }) },
      mastery: { overview: vi.fn().mockResolvedValue({ items: [] }) },
      examReadiness: { get: vi.fn().mockRejectedValue(new Error('404')) },
      sessions: { start: vi.fn(), complete: vi.fn(), pomodoro: vi.fn() },
    },
    characters: { get: vi.fn().mockResolvedValue({ level: 1, xp: 0 }) },
    leaderboard: { list: vi.fn().mockResolvedValue(null) },
  },
  dayApi: { plan: vi.fn(), review: vi.fn(), reviews: vi.fn().mockResolvedValue([]), updateReview: vi.fn() },
  dailyScheduleApi: { toggle: vi.fn(), list: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../components/layout/Header', () => ({ Header: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => <div>braindump</div> }));
vi.mock('../components/taskmanager/RemindersList', () => ({ RemindersList: () => <div>reminders</div> }));
vi.mock('../components/dashboard/EnrollmentBadge', () => ({ EnrollmentBadge: () => <div>enrollment</div> }));
vi.mock('../components/kb/TodayCaptures', () => ({ TodayCaptures: () => <div>captures</div> }));

const overview = () => ({
  date: '2026-12-25', day_name: 'Friday',
  morning: {
    reviews_due: [{ schedule_id: 1, topic_id: 10, topic_name: 'Limits', due_date: '2026-12-25', overdue_days: 0 }],
    next_actions: [], schedule: [], deadlines: [], captured_documents: [],
  },
  evening: { focus_minutes: 25, pomodoros: [], journal: [], daily: {} as never },
  review: null, carry_over: null, captured_today_count: 0,
  priority_topics: [
    { topic_id: 10, topic_name: 'Limits', subject_id: 1, score: 0.9, reason: 'state learning, exam in 4 days' },
    { topic_id: 11, topic_name: 'Integrals', subject_id: 1, score: 0.4, reason: 'waiting on 1 prerequisite' },
  ],
  due_revisions: [
    { schedule_id: 1, topic_id: 10, topic_name: 'Limits', priority: 0.9, priority_reason: 'overdue', overdue_days: 0, effective_due_date: '2026-12-25' },
    { schedule_id: 2, topic_id: 12, topic_name: 'Series', priority: 0.5, priority_reason: 'overdue 2 days', overdue_days: 2, effective_due_date: '2026-12-25' },
  ],
  upcoming_assessments: [{ id: 5, title: 'Midterm', course_id: 1, date: '2027-01-05', days_until: 11 }],
  weak_areas: [{ topic_id: 11, topic_name: 'Integrals', subject_id: 1, score: 0.2, classification: 'weak' }],
  progress: {
    today: { observed_results: 2, sessions: 1, focus_minutes: 25 },
    week: { observed_results: 9, sessions: 3, focus_minutes: 120 },
  },
});

describe('Today daily loop (P6-INT-4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview() as never);
  });

  it('p7_today_daily_loop_keys_render_without_duplicates: each loop item shows once and React reports no duplicate keys', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    render(<MemoryRouter><Today /></MemoryRouter>);
    const loop = await screen.findByRole('region', { name: 'Daily loop' });

    // Limits is already due in the morning block, so the loop's due list shows only the other revision.
    const dueList = within(loop).getByRole('list', { name: 'Due revisions' });
    expect(within(dueList).queryByText('Limits')).toBeNull();
    expect(within(dueList).getByText('Series')).toBeInTheDocument();

    const priorityList = within(loop).getByRole('list', { name: 'Priority topics' });
    expect(within(priorityList).getByText('Limits')).toBeInTheDocument();
    expect(within(priorityList).getByText('Integrals')).toBeInTheDocument();

    const weakList = within(loop).getByRole('list', { name: 'Weak areas' });
    expect(within(weakList).getAllByRole('listitem')).toHaveLength(1);

    expect(within(loop).getByText('Midterm')).toBeInTheDocument();
    expect(within(loop).getByText('2 results · 1 session · 25 min')).toBeInTheDocument();

    const dupKeyWarnings = errorSpy.mock.calls.filter((args: unknown[]) => /same key|two children with the same key/i.test(String(args[0])));
    errorSpy.mockRestore();
    expect(dupKeyWarnings).toHaveLength(0);
  });

  it('shows the loop with duplicate topic ids in the payload only once per list', async () => {
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue({
      ...overview(),
      priority_topics: [
        { topic_id: 11, topic_name: 'Integrals', subject_id: 1, score: 0.4, reason: 'r1' },
        { topic_id: 11, topic_name: 'Integrals', subject_id: 1, score: 0.4, reason: 'r1' },
      ],
      due_revisions: [
        { schedule_id: 2, topic_id: 12, topic_name: 'Series', priority: 0.5, priority_reason: 'x', overdue_days: 2, effective_due_date: '2026-12-25' },
        { schedule_id: 3, topic_id: 12, topic_name: 'Series', priority: 0.5, priority_reason: 'x', overdue_days: 2, effective_due_date: '2026-12-25' },
      ],
    } as never);
    render(<MemoryRouter><Today /></MemoryRouter>);
    const loop = await screen.findByRole('region', { name: 'Daily loop' });
    await waitFor(() => expect(within(loop).getByText('Series')).toBeInTheDocument());
    const priorityList = within(loop).getByRole('list', { name: 'Priority topics' });
    expect(within(priorityList).getAllByRole('listitem')).toHaveLength(1);
    const dueList = within(loop).getByRole('list', { name: 'Due revisions' });
    expect(within(dueList).getAllByRole('listitem')).toHaveLength(1);
  });

  it('hides the loop with no notice when the backend has no daily-loop keys (older backend)', async () => {
    const { priority_topics, due_revisions, upcoming_assessments, weak_areas, progress, ...older } = overview();
    void [priority_topics, due_revisions, upcoming_assessments, weak_areas, progress];
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(older as never);
    render(<MemoryRouter><Today /></MemoryRouter>);
    await screen.findByText('🌅 Morning review');
    expect(screen.queryByRole('region', { name: 'Daily loop' })).toBeNull();
  });
});

describe('Dashboard daily loop (P6-INT-4)', () => {
  it('shows the loop from the loaded Today payload and leaves out weak topics the Learning section already lists', async () => {
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue(overview() as never);
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const loop = await screen.findByRole('region', { name: 'Daily loop' });
    expect(within(loop).getByText('Midterm')).toBeInTheDocument();
    expect(within(loop).getByText('Series')).toBeInTheDocument();
    expect(within(loop).queryByRole('list', { name: 'Weak areas' })).toBeNull();
    expect(loop).toHaveTextContent('No weak areas flagged.');
  });
});

