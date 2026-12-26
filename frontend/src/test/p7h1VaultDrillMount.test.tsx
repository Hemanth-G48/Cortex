import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VaultDashboard } from '../pages/VaultDashboard';
import { endpoints } from '../services/api';

// F-14: the Project Tasks panel must mount after the page above it has rendered,
// otherwise its mount-time scrollIntoView runs while the page is still a "Loading…" placeholder.
// The heatmap batch is the last request the page waits for; hold it open like a slow network would.
const seen = vi.hoisted(() => ({ loadingAtMount: [] as boolean[], release: () => {} }));

vi.mock('../components/vault/ProjectDetail', async () => {
  const { useEffect } = await import('react');
  return {
    ProjectDetail: ({ projectId }: { projectId: number }) => {
      useEffect(() => {
        seen.loadingAtMount.push(document.body.textContent?.includes('Loading…') ?? false);
      }, []);
      return <div data-testid="project-drill">{projectId}</div>;
    },
  };
});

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
        heatmaps: vi.fn().mockImplementation(() => new Promise((resolve) => { seen.release = () => resolve({}); })),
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

describe('p7 H1 vault project drill-down mount order', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seen.loadingAtMount = [];
  });

  it('opens the project drill-down only after the page content has rendered', async () => {
    vi.mocked(endpoints.projects.list).mockResolvedValue([{ id: 1, name: 'Alpha' }] as never);
    render(
      <MemoryRouter initialEntries={['/vault?project=1']}>
        <VaultDashboard />
      </MemoryRouter>,
    );
    // Projects are in while the page still waits on the heatmap batch: the drill-down must not open yet.
    await screen.findByText('Loading…');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByTestId('project-drill')).not.toBeInTheDocument();
    seen.release();
    expect(await screen.findByTestId('project-drill')).toHaveTextContent('1');
    expect(seen.loadingAtMount).toEqual([false]);
  });
});
