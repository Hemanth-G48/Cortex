import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Dashboard } from '../pages/Dashboard';
import { recommendationReason } from '../components/dashboard/dashUtils';
import { endpoints, dailyScheduleApi } from '../services/api';
import type { KbRecommendItem, TodayOverview, WeeklyReviewResponse } from '../services/api';

// Every endpoint the dashboard may call is mocked, so no test reaches the network.
vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { list: vi.fn(), update: vi.fn() },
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
  dailyScheduleApi: { list: vi.fn() },
}));
vi.mock('../components/layout/Header', () => ({ Header: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => <div>braindump</div> }));
vi.mock('../components/taskmanager/RemindersList', () => ({ RemindersList: () => <div>reminders</div> }));
vi.mock('../components/dashboard/EnrollmentBadge', () => ({ EnrollmentBadge: () => <div>enrollment</div> }));
vi.mock('../components/kb/TodayCaptures', () => ({ TodayCaptures: () => <div>captures</div> }));

const mocked = {
  tasks: vi.mocked(endpoints.tasks.list),
  assignments: vi.mocked(endpoints.assignments.list),
  exams: vi.mocked(endpoints.exams.list),
  summary: vi.mocked(endpoints.analytics.summary),
  habits: vi.mocked(endpoints.habits.today),
  today: vi.mocked(endpoints.kb.today.overview),
  weekly: vi.mocked(endpoints.kb.weeklyReview.overview),
  schedule: vi.mocked(dailyScheduleApi.list),
};

// A recommendation in the shape the backend sends (backend/tests/test_p6_recommend_reason.py).
const rec = (over: Partial<KbRecommendItem> = {}): KbRecommendItem => ({
  topic_id: 3,
  topic_name: 'Eigenvalues',
  subject_id: 1,
  score: 0.61,
  ready: true,
  blocked_by: [],
  session_length_mins: 25,
  reasons: { weakness: 0.8 },
  state: 'proficient',
  confidence: 0.45,
  reason: 'Proficient on recent evidence',
  reason_code: 'evidence_below_threshold',
  reason_text: 'Proficient at confidence 0.45, below 0.60: practise to confirm it.',
  ...over,
});

const weak = (topic_id: number, topic_name: string, classification: string) => ({
  topic_id, topic_name, subject_id: 1, score: 0.3, classification,
});

const overview = (next_actions: KbRecommendItem[]): TodayOverview => ({
  date: '2026-12-26',
  day_name: 'Saturday',
  morning: { reviews_due: [], next_actions, schedule: [], deadlines: [], captured_documents: [] },
  evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: {} as never },
  review: null,
  carry_over: null,
  captured_today_count: 0,
} as unknown as TodayOverview);

const weekly = (weak_topics: ReturnType<typeof weak>[]) => ({ weak_topics }) as unknown as WeeklyReviewResponse;

const learningSection = async () => {
  const heading = await screen.findByRole('heading', { name: 'Learning' });
  return heading.closest('section') as HTMLElement;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocked.tasks.mockResolvedValue([]);
  mocked.assignments.mockResolvedValue([]);
  mocked.exams.mockResolvedValue([]);
  mocked.summary.mockResolvedValue({ current_streak: 0, weekly_focus_minutes: 0 } as never);
  mocked.habits.mockResolvedValue([]);
  mocked.schedule.mockResolvedValue([] as never);
  mocked.today.mockResolvedValue(overview([rec()]));
  mocked.weekly.mockResolvedValue(weekly([weak(3, 'Eigenvalues', 'weak'), weak(4, 'Big-O notation', 'unknown')]));
});

describe('Dashboard Learning items show the recommendation reason', () => {
  it('shows the backend reason_text under a Learning item', async () => {
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const learning = await learningSection();
    expect(await within(learning).findByText('Eigenvalues')).toBeInTheDocument();
    expect(
      within(learning).getByText('Proficient at confidence 0.45, below 0.60: practise to confirm it.'),
    ).toBeInTheDocument();
  });

  it('a Learning item with no recommendation shows no reason line', async () => {
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const learning = await learningSection();
    await within(learning).findByText('Big-O notation');
    // Only the Eigenvalues row has a reason, so one state line in the section.
    expect(learning.querySelectorAll('.state-label')).toHaveLength(1);
  });

  it('an older backend without reason_text gets a line derived from reason_code', async () => {
    mocked.today.mockResolvedValue(
      overview([rec({ reason_text: undefined, reason_code: 'blocked_by_prerequisite', state: 'learning' })]),
    );
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const learning = await learningSection();
    expect(await within(learning).findByText('Waiting on a prerequisite')).toBeInTheDocument();
  });
});

describe('recommendationReason', () => {
  it('prefers reason_text, then a line derived from reason_code, then the plain reason', () => {
    expect(recommendationReason(rec())).toBe('Proficient at confidence 0.45, below 0.60: practise to confirm it.');
    expect(recommendationReason(rec({ reason_text: undefined, reason_code: 'weak_state', state: 'learning' })))
      .toBe('Learning: needs practice on recent evidence');
    expect(recommendationReason(rec({ reason_text: undefined, reason_code: 'unknown_code' })))
      .toBe('Proficient on recent evidence');
    expect(recommendationReason(rec({ reason_text: undefined, reason_code: undefined, reason: undefined })))
      .toBeNull();
  });
});
