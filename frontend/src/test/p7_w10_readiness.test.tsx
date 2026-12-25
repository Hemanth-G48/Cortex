import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ExamReadinessCard } from '../components/dashboard/ExamReadinessCard';
import { Dashboard } from '../pages/Dashboard';
import { endpoints, dailyScheduleApi } from '../services/api';
import type { KbExamReadiness, TodayOverview, WeeklyReviewResponse } from '../services/api';

// P6-INT-1 / DASH-4: the readiness card shows buckets only. No percentage, grade or score.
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
      mastery: { overview: vi.fn() },
      examReadiness: { get: vi.fn() },
    },
  },
  dailyScheduleApi: { list: vi.fn() },
}));

vi.mock('../components/layout/Header', () => ({ Header: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => <div>braindump</div> }));
vi.mock('../components/taskmanager/RemindersList', () => ({ RemindersList: () => <div>reminders</div> }));
vi.mock('../components/dashboard/EnrollmentBadge', () => ({ EnrollmentBadge: () => <div>enrollment</div> }));
vi.mock('../components/kb/TodayCaptures', () => ({ TodayCaptures: () => <div>captures</div> }));

// The engine sentence carries a gate score. It must never reach the card.
const readiness: KbExamReadiness = {
  subject_id: 1,
  method: 'exam-readiness-buckets/v1 (default applied by the orchestrator, owner not yet decided)',
  topic_count: 3,
  buckets: {
    strong: [{ topic_id: 2, name: 'Limits', state: 'strong', n_raw: 6, n_days: 6, unmet_prerequisites: 0, reason: 'score 1.00, confidence 0.67: strong.' }],
    weak: [{ topic_id: 1, name: 'Derivatives', state: 'learning', n_raw: 3, n_days: 3, unmet_prerequisites: 0, reason: 'score 0.00: learning.' }],
    insufficient_evidence: [{ topic_id: 3, name: 'Integrals', state: 'not_assessed', n_raw: 0, n_days: 0, unmet_prerequisites: 0, reason: 'no observed result' }],
    prerequisite_gaps: [],
  },
  priority_revision: [{ topic_id: 1, name: 'Derivatives', priority: 0.7, reason: 'overdue 3 days', overdue_days: 3 }],
  days_remaining: 12,
  weighting: 'unknown',
  confidence: 'medium',
  data_limitations: [
    'weighting unknown: no course weights recorded for this subject',
    'buckets come from observed results only; they are not a prediction of an exam result',
  ],
};

const NO_GRADE = /%|percent|grade|score|\bready\b|\bpass(ed)?\b/i;

describe('ExamReadinessCard (P6-INT-1, DASH-4)', () => {
  it('p6_ui_readiness_no_grade_text: shows buckets and limitations, with no grade, percentage or score', () => {
    const { container } = render(<MemoryRouter><ExamReadinessCard data={readiness} /></MemoryRouter>);
    const text = container.textContent ?? '';
    expect(text).not.toMatch(NO_GRADE);
    expect(screen.getByText('Strong')).toBeInTheDocument();
    expect(screen.getByText('Weak')).toBeInTheDocument();
    expect(screen.getByText('Insufficient evidence')).toBeInTheDocument();
    expect(screen.getByText('Limits')).toBeInTheDocument();
    expect(screen.getByText('12 days to exam')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Data limitations' })).toBeInTheDocument();
  });
});

describe('Dashboard places the readiness card (P6-INT-1)', () => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const renderDash = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.tasks.list).mockResolvedValue([]);
    vi.mocked(endpoints.assignments.list).mockResolvedValue([]);
    vi.mocked(endpoints.exams.list).mockResolvedValue([]);
    vi.mocked(endpoints.analytics.summary).mockResolvedValue({ current_streak: 0, weekly_focus_minutes: 0 } as never);
    vi.mocked(endpoints.habits.today).mockResolvedValue([]);
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue({
      date: today(), day_name: 'Monday',
      morning: { reviews_due: [], next_actions: [], schedule: [], deadlines: [], captured_documents: [] },
      evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: {} as never },
      review: null, carry_over: null, captured_today_count: 0,
    } as TodayOverview);
    vi.mocked(endpoints.kb.weeklyReview.overview).mockResolvedValue({ weak_topics: [] } as unknown as WeeklyReviewResponse);
    vi.mocked(endpoints.kb.recommend.next).mockResolvedValue({ items: [] } as never);
    vi.mocked(dailyScheduleApi.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.mastery.overview).mockResolvedValue({
      items: [{ topic_id: 1, subject_id: 1 }],
    } as never);
  });

  it('p7_readiness_card_has_no_grade_text: the card on Dashboard has no grade, percentage or score', async () => {
    vi.mocked(endpoints.kb.examReadiness.get).mockResolvedValue(readiness);
    renderDash();
    const region = await screen.findByRole('region', { name: 'Exam readiness' });
    expect(region.textContent ?? '').not.toMatch(NO_GRADE);
    expect(endpoints.kb.examReadiness.get).toHaveBeenCalledWith(1);
  });

  it('hides the card with a short notice when the readiness route is missing', async () => {
    vi.mocked(endpoints.kb.examReadiness.get).mockRejectedValue(new Error('404 Not Found'));
    renderDash();
    expect(await screen.findByText('Exam readiness unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Exam readiness' })).toBeNull();
  });

  it('hides the card when the response has only insufficient evidence', async () => {
    vi.mocked(endpoints.kb.examReadiness.get).mockResolvedValue({
      ...readiness,
      buckets: { strong: [], weak: [], prerequisite_gaps: [], insufficient_evidence: readiness.buckets.insufficient_evidence },
      priority_revision: [],
    });
    renderDash();
    expect(await screen.findByText('Exam readiness: not enough observed results yet.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Exam readiness' })).toBeNull();
  });

  it('shows the not-enough-results notice and makes no readiness call when no subject has topics', async () => {
    vi.mocked(endpoints.kb.mastery.overview).mockResolvedValue({ items: [] } as never);
    renderDash();
    await waitFor(() => expect(screen.getByText('Exam readiness: not enough observed results yet.')).toBeInTheDocument());
    expect(endpoints.kb.examReadiness.get).not.toHaveBeenCalled();
  });
});
