import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VaultDashboard } from '../pages/VaultDashboard';
import { PerformanceWidget } from '../components/vault/PerformanceWidget';
import { HabitStatistics } from '../components/vault/HabitStatistics';
import { endpoints } from '../services/api';

vi.mock('../components/vault/ProjectDetail', () => ({
  ProjectDetail: ({ projectId }: { projectId: number }) => <div data-testid="project-drill">{projectId}</div>,
}));

vi.mock('../services/api', () => {
  const empty = () => Promise.resolve([]);
  return {
    endpoints: {
      login: vi.fn().mockResolvedValue({
        user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
      }),
      vault: {
        summary: vi.fn().mockResolvedValue({ overdue_tasks: 0, overdue_last_week: 0, current_week_streaks: [] }),
        calendar: vi.fn().mockResolvedValue({ days: [] }),
        tasks: vi.fn().mockImplementation(empty),
      },
      habits: {
        list: vi.fn().mockImplementation(empty),
        heatmap: vi.fn().mockImplementation(empty),
        heatmaps: vi.fn().mockImplementation(empty),
        logs: vi.fn().mockImplementation(empty),
        stats: vi.fn().mockRejectedValue(new Error('no stats')),
        logToday: vi.fn(),
        deleteLog: vi.fn(),
      },
      projects: {
        list: vi.fn().mockImplementation(empty),
        summaries: vi.fn().mockResolvedValue({}),
      },
      tasks: { list: vi.fn().mockImplementation(empty), update: vi.fn() },
    },
  };
});

describe('p7 Fd vault dashboard and widgets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_projects_link_opens_vault_with_project', async () => {
    vi.mocked(endpoints.projects.list).mockResolvedValue([
      { id: 1, name: 'Alpha' },
      { id: 2, name: 'Beta' },
    ] as never);
    render(
      <MemoryRouter initialEntries={['/vault?project=2']}>
        <VaultDashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('project-drill')).toHaveTextContent('2');
  });

  it('does not open a project drill-down without the project param', async () => {
    vi.mocked(endpoints.projects.list).mockResolvedValue([{ id: 1, name: 'Alpha' }] as never);
    render(
      <MemoryRouter initialEntries={['/vault']}>
        <VaultDashboard />
      </MemoryRouter>,
    );
    await screen.findByText(/Good day/);
    expect(screen.queryByTestId('project-drill')).not.toBeInTheDocument();
  });

  it('p7_fd_unknown_overdue_last_week_is_not_zero', async () => {
    vi.mocked(endpoints.vault.summary).mockResolvedValue({ overdue_tasks: 0, current_week_streaks: [] } as never);
    render(
      <MemoryRouter>
        <VaultDashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Tasks overdue last week: not available')).toBeInTheDocument();
    expect(screen.queryByText(/You have 0 tasks overdue last week/)).not.toBeInTheDocument();
  });

  it('p7_fd_performance_widget_shows_known_count', () => {
    render(<PerformanceWidget date="Tue" overdueTasks={2} overdueLastWeek={4} />);
    expect(screen.getByText('You have 4 tasks overdue last week')).toBeInTheDocument();
  });

  it('p7_fd_habit_stats_unknown_is_not_zero', () => {
    render(
      <HabitStatistics
        stats={[{ habit: 'Read', records_this_month: 2, days_missed: null, is_new_record: null }]}
      />,
    );
    expect(screen.getByText('not available')).toBeInTheDocument();
    expect(screen.queryByText('New record')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });
});
