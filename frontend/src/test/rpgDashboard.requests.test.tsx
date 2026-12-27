import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { endpoints } from '../services/api';
import { useProfile } from '../hooks/useProfile';
import { RPGDashboard } from '../pages/RPGDashboard';
import { resetRequestCache } from '../data/testing';

// P8-GD-D: RPGDashboard's fetchAll read profile?.id without listing it in its
// deps. Each endpoint must be fetched once per mount, and once more when the
// owner profile changes (the id is a real dependency; with keyed requests that is only the character).
vi.mock('../services/api', () => ({
  endpoints: {
    characters: { get: vi.fn() },
    quests: { list: vi.fn() },
    missions: { list: vi.fn() },
    lifeAreas: { list: vi.fn() },
    kb: { domains: vi.fn() },
    schedule: { list: vi.fn() },
    rewards: { claimed: vi.fn() },
  },
}));
vi.mock('../hooks/useProfile', () => ({ useProfile: vi.fn() }));
vi.mock('../components/rpg/WeeklyCalendar', () => ({ WeeklyCalendar: () => <div>calendar</div> }));

const fetchers = () => [
  endpoints.characters.get,
  endpoints.quests.list,
  endpoints.missions.list,
  endpoints.lifeAreas.list,
  endpoints.kb.domains,
  endpoints.rewards.claimed,
] as const; // schedule is fetched by WeeklyCalendar, which this test mocks

const callCounts = () => fetchers().map((f) => vi.mocked(f).mock.calls.length);

const flushCycles = async (n = 10) => {
  for (let i = 0; i < n; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
};

describe('RPGDashboard request count (P8-GD-D)', () => {
  beforeEach(() => {
    resetRequestCache();
    vi.mocked(useProfile).mockReturnValue({ profile: { id: 1 } } as never);
    vi.mocked(endpoints.characters.get).mockResolvedValue({ id: 1, xp: 120, level: 1 } as never);
    vi.mocked(endpoints.quests.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.missions.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.lifeAreas.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.domains).mockResolvedValue({ domains: [] } as never);
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.rewards.claimed).mockResolvedValue([] as never);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('fetches each endpoint once per mount, with no loop after the results render', async () => {
    render(<MemoryRouter><RPGDashboard /></MemoryRouter>);
    await flushCycles(20);

    expect(callCounts()).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('refetches exactly once when the owner profile changes', async () => {
    const view = render(<MemoryRouter><RPGDashboard /></MemoryRouter>);
    await flushCycles(10);
    expect(callCounts()).toEqual([1, 1, 1, 1, 1, 1]);

    vi.mocked(useProfile).mockReturnValue({ profile: { id: 2 } } as never);
    view.rerender(<MemoryRouter><RPGDashboard /></MemoryRouter>);
    await flushCycles(10);
    // Requests are keyed and shared: only the character request depends on the owner id, so it alone refetches.
    expect(callCounts()).toEqual([2, 1, 1, 1, 1, 1]);
    // The refetch must use the new owner, not the id captured on first render.
    expect(vi.mocked(endpoints.characters.get).mock.calls.at(-1)?.[0]).toBe(2);
  });

  it('stays bounded under StrictMode: at most 2 per endpoint', async () => {
    render(<StrictMode><MemoryRouter><RPGDashboard /></MemoryRouter></StrictMode>);
    await flushCycles(20);

    for (const n of callCounts()) {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(2);
    }
  });
});
