import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/layout/Sidebar';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    vault: { summary: vi.fn() },
    habits: { list: vi.fn(), stats: vi.fn() },
    kb: { jobs: { list: vi.fn() }, health: vi.fn() },
  },
}));

vi.mock('../hooks/useProfile', () => ({
  useProfile: () => ({ profile: { name: 'Alex' } }),
}));

// Child widgets have their own data needs; this test covers only the sidebar's polling.
vi.mock('../components/widgets/NavLinks', () => ({ NavLinks: () => null }));
vi.mock('../components/shared/ThemeSwitcher', () => ({ ThemeSwitcher: () => null }));
vi.mock('../components/widgets/DigitalClock', () => ({ DigitalClock: () => null }));
vi.mock('../components/widgets/ProgressBars', () => ({ ProgressBars: () => null }));
vi.mock('../components/widgets/QuickActions', () => ({ QuickActions: () => null }));
vi.mock('../components/widgets/GoalTracker', () => ({ GoalTracker: () => null }));
vi.mock('../components/vault/PerformanceWidget', () => ({ PerformanceWidget: () => null }));
vi.mock('../components/vault/HabitStatistics', () => ({ HabitStatistics: () => null }));

const running = { items: [{ status: 'running' }, { status: 'queued' }, { status: 'done' }] };

// Drain the promise chains of the effects under fake timers.
const flush = () => act(async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
});

describe('Sidebar polling (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(endpoints.vault.summary).mockResolvedValue({ overdue_tasks: 0 } as never);
    vi.mocked(endpoints.habits.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.health).mockResolvedValue({ score: 80 } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('p7_sidebar_failed_counts_not_zero', async () => {
    vi.mocked(endpoints.kb.jobs.list)
      .mockResolvedValueOnce(running as never)
      .mockRejectedValue(new Error('poll failed'));

    render(<MemoryRouter><Sidebar /></MemoryRouter>);
    await flush();
    expect(screen.getByText(/2 vault jobs running/)).toBeInTheDocument();

    // A failed poll keeps the last known count; it must not read as "no jobs".
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText(/2 vault jobs running/)).toBeInTheDocument();
  });
});
