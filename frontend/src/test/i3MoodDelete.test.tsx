import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SleepScreen } from '../pages/SleepScreen';
import { endpoints, moodApi } from '../services/api';
import { renderE3 } from './e3Harness';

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

vi.mock('../services/api', () => ({
  endpoints: {
    sleep: { summary: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  },
  moodApi: { analytics: vi.fn(), list: vi.fn(), create: vi.fn(), delete: vi.fn() },
  MOODS: ['stressed', 'focused', 'relaxed'],
}));

const week = [
  { date: '2026-12-12', hours: 7.5, quality: 4 },
  { date: '2026-12-13', hours: 6.0, quality: 3 },
  { date: '2026-12-14', hours: 8.0, quality: 5 },
];

const entries = [
  { id: 11, mood: 'focused', energy: 4, note: 'Deep work', logged_at: '2026-12-20T09:30:00' },
  { id: 12, mood: 'relaxed', energy: 3, note: null, logged_at: '2026-12-19T21:10:00' },
];

const renderPage = () => renderE3(<SleepScreen />, { hub: 'life', tab: 'sleep' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.sleep.summary).mockResolvedValue({ target_hours: 8, last_night: week[2], week, avg_hours: 7.17, nights_under_target: 2 } as never);
  vi.mocked(endpoints.sleep.list).mockResolvedValue([] as never);
  vi.mocked(moodApi.analytics).mockResolvedValue({
    total_entries: 2,
    avg_energy: 3.5,
    dominant_mood: 'focused',
    distribution: [{ mood: 'focused', count: 1 }, { mood: 'relaxed', count: 1 }],
    daily_trend: [],
  } as never);
  vi.mocked(moodApi.list).mockResolvedValue(entries as never);
});

describe('FE-I3 F-04 mood check-in delete', () => {
  it('lists recent mood check-ins with a delete control per entry', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 3, name: 'Recent check-ins' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Recent mood check-ins' });
    expect(within(table).getByText('Deep work')).toBeInTheDocument();
    expect(within(table).getByText(/relaxed/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Delete mood check-in from / })).toHaveLength(2);
    expect(moodApi.list).toHaveBeenCalledTimes(1);
  });

  it('deletes only after a ConfirmDialog, refreshes the lists and offers Undo that re-creates the entry', async () => {
    vi.mocked(moodApi.delete).mockResolvedValue({ ok: true } as never);
    vi.mocked(moodApi.create).mockResolvedValue(entries[0] as never);
    const { toast } = renderPage();
    await screen.findByText('Deep work');

    const deleteButtons = screen.getAllByRole('button', { name: /^Delete mood check-in from / });
    fireEvent.click(deleteButtons[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(moodApi.delete).not.toHaveBeenCalled();

    fireEvent.click(deleteButtons[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(moodApi.delete).toHaveBeenCalledWith(11));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Deleted “focused” mood check-in', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })),
    );
    await waitFor(() => expect(moodApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(moodApi.analytics).toHaveBeenCalledTimes(2));

    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “focused” mood check-in')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(moodApi.create).toHaveBeenCalledWith({ mood: 'focused', energy: 4, note: 'Deep work' }));
  });
});
