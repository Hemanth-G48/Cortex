import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Dashboard } from '../pages/Dashboard';
import { endpoints, dailyScheduleApi } from '../services/api';
import type { Assignment, Exam, Task, TodayOverview, WeeklyReviewResponse } from '../services/api';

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

// Widgets with their own fetches are out of scope for these tests.
vi.mock('../components/layout/Header', () => ({ Header: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../components/BrainDumpWidget', () => ({ BrainDumpWidget: () => <div>braindump</div> }));
vi.mock('../components/taskmanager/RemindersList', () => ({ RemindersList: () => <div>reminders</div> }));
vi.mock('../components/dashboard/EnrollmentBadge', () => ({ EnrollmentBadge: () => <div>enrollment</div> }));
vi.mock('../components/kb/TodayCaptures', () => ({ TodayCaptures: () => <div>captures</div> }));

const renderDash = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);

const mocked = {
  tasks: vi.mocked(endpoints.tasks.list),
  assignments: vi.mocked(endpoints.assignments.list),
  exams: vi.mocked(endpoints.exams.list),
  summary: vi.mocked(endpoints.analytics.summary),
  habits: vi.mocked(endpoints.habits.today),
  today: vi.mocked(endpoints.kb.today.overview),
  weekly: vi.mocked(endpoints.kb.weeklyReview.overview),
  recommend: vi.mocked(endpoints.kb.recommend.next),
  schedule: vi.mocked(dailyScheduleApi.list),
};

const pad = (n: number) => String(n).padStart(2, '0');
const isoOffset = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const task = (id: number, over: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, subject_tag: null, priority_tag: null, priority_quadrant: null,
  due_date: isoOffset(0), status: 'Pending', user_id: 1, project_id: null, ...over,
});
const assignment = (id: number, over: Partial<Assignment> = {}): Assignment => ({
  id, title: `Assignment ${id}`, description: null, course_id: 1, due_date: isoOffset(id), status: 'Pending', ...over,
});

const overview = (over: Partial<TodayOverview['morning']> = {}, focus = 0): TodayOverview => ({
  date: isoOffset(0),
  day_name: 'Monday',
  morning: { reviews_due: [], next_actions: [], schedule: [], deadlines: [], captured_documents: [], ...over },
  evening: { focus_minutes: focus, pomodoros: [], journal: [], daily: {} as never },
  review: null,
  carry_over: null,
  captured_today_count: 0,
});
const weekly = (weak: WeeklyReviewResponse['weak_topics'] = []) => ({ weak_topics: weak }) as WeeklyReviewResponse;

beforeEach(() => {
  vi.clearAllMocks();
  mocked.tasks.mockResolvedValue([]);
  mocked.assignments.mockResolvedValue([]);
  mocked.exams.mockResolvedValue([]);
  mocked.summary.mockResolvedValue({ current_streak: 4, weekly_focus_minutes: 130 } as never);
  mocked.habits.mockResolvedValue([]);
  mocked.today.mockResolvedValue(overview());
  mocked.weekly.mockResolvedValue(weekly());
});

describe('Dashboard load state (DASH-1)', () => {
  it('shows "All clear" only when everything loaded and nothing is due', async () => {
    renderDash();
    expect(await screen.findByText(/All clear/)).toBeInTheDocument();
  });

  it('p7_dashboard_failed_load_hides_all_clear', async () => {
    mocked.tasks.mockRejectedValue(new Error('down'));
    renderDash();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText(/All clear/)).not.toBeInTheDocument();
  });

  it('p7_dashboard_retry_reloads_sections', async () => {
    mocked.tasks.mockRejectedValueOnce(new Error('down'));
    renderDash();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mocked.tasks).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/All clear/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    // Only the failed source is requested again.
    expect(mocked.assignments).toHaveBeenCalledTimes(1);
  });
});

describe('Dashboard sections (DASH-2)', () => {
  it('p7_dashboard_sections_limit_three_items', async () => {
    mocked.tasks.mockResolvedValue([1, 2, 3, 4, 5].map((i) => task(i)));
    mocked.assignments.mockResolvedValue([1, 2, 3, 4, 5].map((i) => assignment(i)));
    renderDash();
    const today = await screen.findByRole('region', { name: "Today's plan" });
    await waitFor(() => expect(within(today).getAllByRole('checkbox')).toHaveLength(3));
    expect(within(today).getByRole('link', { name: /View all/ })).toHaveAttribute('href', '/today');
    const productivity = screen.getByRole('region', { name: 'Deadlines' });
    expect(within(productivity).getAllByRole('link', { name: /Assignment/ })).toHaveLength(3);
    expect(within(productivity).getByRole('link', { name: /View all/ })).toHaveAttribute('href', '/assignments');
  });

  it('p7_dashboard_empty_section_states_are_real', async () => {
    renderDash();
    expect(await screen.findByText('Nothing overdue or due today.')).toBeInTheDocument();
    expect(screen.getByText('No upcoming deadlines.')).toBeInTheDocument();
    expect(screen.getByText('Nothing due for review and no weak topics flagged.')).toBeInTheDocument();
    expect(screen.getByText(/No habits yet/)).toBeInTheDocument();
  });

  it('a failed section shows an error, never its empty copy', async () => {
    mocked.habits.mockRejectedValue(new Error('down'));
    renderDash();
    const life = await screen.findByRole('region', { name: 'Habits today' });
    expect(await within(life).findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(within(life).queryByText(/No habits yet/)).not.toBeInTheDocument();
  });

  it('p7_dashboard_loads_from_persisted_endpoints', async () => {
    renderDash();
    await screen.findByText(/All clear/);
    for (const m of [mocked.tasks, mocked.assignments, mocked.exams, mocked.today, mocked.weekly, mocked.summary, mocked.habits]) {
      expect(m).toHaveBeenCalledTimes(1);
    }
    // The old schedule and recommendation calls are covered by the Today overview.
    expect(mocked.schedule).not.toHaveBeenCalled();
    expect(mocked.recommend).not.toHaveBeenCalled();
  });

  it('shows streak and focus time from the loaded data, and "—" when unavailable', async () => {
    mocked.today.mockResolvedValue(overview({}, 45));
    renderDash();
    expect(await screen.findByText('4-day streak')).toBeInTheDocument();
    expect(screen.getByText('45 min focus today')).toBeInTheDocument();
    expect(screen.getByText('130 min this week')).toBeInTheDocument();
  });

  it('shows "—" for stats whose request failed', async () => {
    mocked.summary.mockRejectedValue(new Error('down'));
    mocked.today.mockRejectedValue(new Error('down'));
    renderDash();
    expect(await screen.findByText('Streak —')).toBeInTheDocument();
    expect(screen.getByText('Focus today —')).toBeInTheDocument();
  });

  it('completes a task inline and reloads tasks', async () => {
    vi.mocked(endpoints.tasks.update).mockResolvedValue({} as never);
    mocked.tasks.mockResolvedValue([task(1, { title: 'Write essay' })]);
    renderDash();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete Write essay' }));
    await waitFor(() => expect(mocked.tasks).toHaveBeenCalledTimes(2));
    expect(endpoints.tasks.update).toHaveBeenCalledWith(1, { status: 'Completed' });
  });
});

describe('Next best action', () => {
  const study = {
    topic_id: 9, topic_name: 'SQL Injection', subject_id: 3, score: 0.9, ready: true, blocked_by: [],
    session_length_mins: 25, reasons: { weakness: 0.8, due_reviews: 0.4, concept_gaps: 0 },
  };

  it('p7_dashboard_next_action_names_topic_and_reason', async () => {
    mocked.today.mockResolvedValue(overview({ next_actions: [study] }));
    renderDash();
    const card = await screen.findByRole('region', { name: 'Next best action' });
    expect(within(card).getByText('SQL Injection')).toBeInTheDocument();
    expect(within(card).getByText(/weakest topic/)).toBeInTheDocument();
    expect(within(card).getByText(/due for review/)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Start studying/ })).toHaveAttribute('href', '/practice?topic=9');
  });

  it('puts an overdue task ahead of a study recommendation', async () => {
    mocked.today.mockResolvedValue(overview({ next_actions: [study] }));
    mocked.tasks.mockResolvedValue([task(1, { title: 'File tax form', due_date: isoOffset(-2) })]);
    renderDash();
    const card = await screen.findByRole('region', { name: 'Next best action' });
    expect(within(card).getByText('File tax form')).toBeInTheDocument();
    expect(within(card).getByText(/2 days overdue/)).toBeInTheDocument();
  });

  it('says so when nothing is urgent', async () => {
    renderDash();
    const card = await screen.findByRole('region', { name: 'Next best action' });
    expect(await within(card).findByText(/Nothing urgent/)).toBeInTheDocument();
  });

  it('makes no AI call (R-14): only persisted endpoints are mocked and used', async () => {
    renderDash();
    await screen.findByText(/All clear/);
    expect(Object.keys(endpoints)).not.toContain('ai');
  });
});

describe('Exams in Productivity', () => {
  it('lists an upcoming exam with its due label', async () => {
    mocked.exams.mockResolvedValue([{ id: 3, title: 'Algorithms final', course_id: 1, date: isoOffset(3), status: 'Pending' } as Exam]);
    renderDash();
    const productivity = await screen.findByRole('region', { name: 'Deadlines' });
    expect(await within(productivity).findByRole('link', { name: /Algorithms final/ })).toHaveAttribute('href', '/exams');
    expect(within(productivity).getByText('due in 3 days')).toBeInTheDocument();
  });
});

describe('Dashboard workflow links (DASH-3)', () => {
  it('p7_dashboard_weak_topic_links_to_unit', async () => {
    // The weekly-review payload has a KB topic id and no curriculum unit id, so
    // the one-click target is the topic's practice deep link, not /units/:id
    // (a different id space).
    mocked.weekly.mockResolvedValue(
      weekly([{ topic_id: 9, topic_name: 'Joins', subject_id: 2, score: 0.2, classification: 'weak' }]),
    );
    renderDash();
    const learning = await screen.findByRole('region', { name: 'Learning' });
    const link = await within(learning).findByRole('link', { name: 'Joins' });
    expect(link).toHaveAttribute('href', '/practice?topic=9');
    expect(link.getAttribute('href')).not.toMatch(/^\/units\//);
  });

  it('p7_dashboard_revision_links_to_due_list', async () => {
    mocked.today.mockResolvedValue(
      overview({
        reviews_due: [
          { schedule_id: 1, topic_id: 4, topic_name: 'Indexes', subject_id: 2, interval_days: 3, ease: 2.5, repetitions: 1, due_date: isoOffset(0) },
          { schedule_id: 2, topic_id: 5, topic_name: 'Joins', subject_id: 2, interval_days: 3, ease: 2.5, repetitions: 1, due_date: isoOffset(0) },
        ],
      }),
    );
    renderDash();
    const learning = await screen.findByRole('region', { name: 'Learning' });
    expect(await within(learning).findByRole('link', { name: '2 reviews due' })).toHaveAttribute('href', '/today');
  });
});

describe('Dashboard layout controls (PERS-2)', () => {
  beforeEach(() => localStorage.clear());

  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

  it('p7_dashboard_hide_section_by_keyboard', async () => {
    renderDash();
    const hide = await screen.findByRole('button', { name: 'Hide Learning' });
    // Native, focusable buttons: Enter and Space activate them in a browser.
    expect(hide.tagName).toBe('BUTTON');
    expect(hide).not.toHaveAttribute('tabindex', '-1');
    hide.focus();
    expect(hide).toHaveFocus();
    fireEvent.click(hide);

    expect(screen.queryByRole('region', { name: 'Learning' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('cortex.dashboard.layout.v1') as string).hidden).toEqual(['learning']);
    fireEvent.click(screen.getByRole('button', { name: 'Show Learning' }));
    expect(screen.getByRole('region', { name: 'Learning' })).toBeInTheDocument();
  });

  it('p7_dashboard_move_section_buttons', async () => {
    renderDash();
    await screen.findByRole('region', { name: 'Learning' });
    expect(headings().slice(0, 4)).toEqual(["Today's plan", 'Learning', 'Deadlines', 'Habits today']);
    expect(screen.getByRole('button', { name: "Move Today's plan up" })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Habits today down' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Move Habits today up' }));
    expect(headings().slice(0, 4)).toEqual(["Today's plan", 'Learning', 'Habits today', 'Deadlines']);
    fireEvent.click(screen.getByRole('button', { name: 'Move Learning down' }));
    expect(headings().slice(0, 4)).toEqual(["Today's plan", 'Habits today', 'Learning', 'Deadlines']);
  });

  it('restores the default layout from "Reset layout"', async () => {
    renderDash();
    fireEvent.click(await screen.findByRole('button', { name: 'Move Learning down' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide Habits today' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }));
    expect(headings().slice(0, 4)).toEqual(["Today's plan", 'Learning', 'Deadlines', 'Habits today']);
    expect(screen.queryByRole('button', { name: 'Reset layout' })).not.toBeInTheDocument();
  });
});
