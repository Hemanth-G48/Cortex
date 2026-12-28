import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SleepScreen } from '../pages/SleepScreen';
import { endpoints, moodApi } from '../services/api';
import { renderInHub } from './renderInHub';

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ children }: { children: React.ReactNode }) => <div data-testid="sleep-line-chart">{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
  ReferenceLine: () => null,
}));

const fixture = [
  { date: '2026-12-12', hours: 7.5, quality: 4 },
  { date: '2026-12-13', hours: 6.0, quality: 3 },
  { date: '2026-12-14', hours: 8.0, quality: 5 },
];

describe('SleepScreen', () => {
  beforeEach(() => {
    vi.spyOn(endpoints.sleep, 'list').mockResolvedValue([]);
    vi.spyOn(moodApi, 'analytics').mockResolvedValue({ total_entries: 0, distribution: [], dominant_mood: null, avg_energy: null } as never);
    vi.spyOn(endpoints.sleep, 'summary').mockResolvedValue({
      target_hours: 8,
      last_night: fixture[2],
      week: fixture,
      avg_hours: 7.17,
      nights_under_target: 2,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the sleep chart from the summary data', async () => {
    renderInHub(<SleepScreen />, { hub: 'life', tab: 'sleep' });
    await waitFor(() => expect(screen.getByTestId('sleep-line-chart')).toBeInTheDocument());
    expect(screen.getByText(/Average 7\.2h/)).toBeInTheDocument();
    expect(screen.getByText(/2 night\(s\) under/)).toBeInTheDocument();
  });

  it('p7_sleep_chart_has_text_summary', async () => {
    renderInHub(<SleepScreen />, { hub: 'life', tab: 'sleep' });
    await waitFor(() => expect(screen.getByTestId('sleep-line-chart')).toBeInTheDocument());
    // DS-5: the chart has a text alternative under it (average, nights under target, last night).
    expect(screen.getByText(/Average 7\.2h · 2 night\(s\) under the 8h target · Last night 8\.0h/)).toBeInTheDocument();
  });

  it('shows an empty state when there is no sleep data', async () => {
    vi.spyOn(endpoints.sleep, 'summary').mockResolvedValue({
      target_hours: 8,
      last_night: null,
      week: [],
      avg_hours: null,
      nights_under_target: 0,
    });
    renderInHub(<SleepScreen />, { hub: 'life', tab: 'sleep' });
    await waitFor(() => expect(screen.getByTestId('sleep-empty-state')).toBeInTheDocument());
    expect(screen.queryByTestId('sleep-line-chart')).not.toBeInTheDocument();
  });
});
