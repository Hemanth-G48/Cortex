import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Dashboard } from '../pages/Dashboard';
import { endpoints, dailyScheduleApi } from '../services/api';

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
vi.mock('../components/kb/NextUpCard', () => ({ NextUpCard: () => <div>nextup</div> }));

const renderDash = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);

const mocked = {
  tasks: vi.mocked(endpoints.tasks.list),
  assignments: vi.mocked(endpoints.assignments.list),
  exams: vi.mocked(endpoints.exams.list),
  schedule: vi.mocked(dailyScheduleApi.list),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocked.tasks.mockResolvedValue([]);
  mocked.assignments.mockResolvedValue([]);
  mocked.exams.mockResolvedValue([]);
  mocked.schedule.mockResolvedValue([]);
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
  });
});
