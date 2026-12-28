import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { endpoints } from '../services/api';
import { TodayCaptures } from '../components/kb/TodayCaptures';

// Request-loop regression (P8-GD-D): TodayCaptures re-ran its fetch on every
// re-render because `load` changed identity each render. Each endpoint must be
// fetched once per mount, and re-renders caused by the results must not refetch.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: { dailyNotes: { today: vi.fn() } },
    dailyLogs: { list: vi.fn() },
    journal: { list: vi.fn() },
  },
}));

const notes = {
  date: '2026-12-27',
  documents: [{ id: 1, title: 'Morning note', quality_score: 80 }],
  schedule: [],
  journal: [],
};

const counts = () => ({
  notes: vi.mocked(endpoints.kb.dailyNotes.today).mock.calls.length,
  logs: vi.mocked(endpoints.dailyLogs.list).mock.calls.length,
  journal: vi.mocked(endpoints.journal.list).mock.calls.length,
});

// Flush several effect/render/promise cycles. A loop shows up as growing counts.
const flushCycles = async (n = 10) => {
  for (let i = 0; i < n; i++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  }
};

describe('TodayCaptures request count (P8-GD-D)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(endpoints.kb.dailyNotes.today).mockResolvedValue(notes as never);
    vi.mocked(endpoints.dailyLogs.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.journal.list).mockResolvedValue(
      [{ id: 9, content: 'Journal line', mood: null, tags: null }] as never,
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('fetches each endpoint once per mount and does not refetch on its own re-renders', async () => {
    render(<MemoryRouter><TodayCaptures /></MemoryRouter>);
    await flushCycles(20);

    // The result triggers a re-render (the widget shows the note); that must not refetch.
    expect(screen.getByText('Captured today')).toBeTruthy();
    expect(counts()).toEqual({ notes: 1, logs: 1, journal: 1 });
  });

  it('stays silent at idle: no refetch after the old 60 s tick (steady-state budget <= 4 req/min)', async () => {
    render(<MemoryRouter><TodayCaptures /></MemoryRouter>);
    await flushCycles(10);
    expect(counts()).toEqual({ notes: 1, logs: 1, journal: 1 });

    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    await flushCycles(10);
    expect(counts()).toEqual({ notes: 1, logs: 1, journal: 1 });
  });

  it('stays bounded under StrictMode (dev double-invoked effects): at most 2 per endpoint', async () => {
    render(<StrictMode><MemoryRouter><TodayCaptures /></MemoryRouter></StrictMode>);
    await flushCycles(20);

    const c = counts();
    for (const n of Object.values(c)) {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(2);
    }
  });
});
