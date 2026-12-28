/** G1 Insights: one request per endpoint on mount, and the quality list's filter + paging. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Analytics } from '../pages/Analytics';
import { QualityList } from '../pages/QualityList';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      stats: vi.fn(),
      dailyNotes: { today: vi.fn() },
      learningAnalytics: { get: vi.fn() },
      quality: { list: vi.fn() },
    },
    habits: { calendar: vi.fn() },
    analytics: { summary: vi.fn(), weeklyFocus: vi.fn(), heatmap: vi.fn() },
    grades: { gpa: vi.fn(), list: vi.fn() },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  const e = endpoints as never as Record<string, any>;
  e.kb.stats.mockResolvedValue({ document_count: 1 });
  e.kb.dailyNotes.today.mockResolvedValue(null);
  e.kb.learningAnalytics.get.mockRejectedValue(new Error('not under test'));
  e.habits.calendar.mockResolvedValue([]);
  e.analytics.summary.mockResolvedValue({
    total_focus_minutes: 10, weekly_focus_minutes: 5, completed_assignments: 0, total_assignments: 0,
    completion_rate: 0, gpa: null, total_xp: 0, level: 1, current_streak: 0,
  });
  e.analytics.weeklyFocus.mockResolvedValue([{ week: '2026-07-01', label: '2026-07-01', minutes: 10 }]);
  e.analytics.heatmap.mockResolvedValue([{ date: '2026-07-01', minutes: 10 }]);
  e.grades.gpa.mockResolvedValue({ gpa: null, courses: [] });
  e.grades.list.mockResolvedValue([]);
});

describe('Analytics tab requests', () => {
  it('asks for every endpoint exactly once on mount', async () => {
    render(<Analytics />);
    await screen.findByText('Weekly focus');
    await waitFor(() => expect(screen.getByText('Focus heatmap')).toBeInTheDocument());
    for (const fn of [
      endpoints.kb.stats, endpoints.kb.dailyNotes.today, endpoints.kb.learningAnalytics.get, endpoints.habits.calendar,
      endpoints.analytics.summary, endpoints.analytics.weeklyFocus, endpoints.analytics.heatmap, endpoints.grades.gpa, endpoints.grades.list,
    ]) expect(fn).toHaveBeenCalledTimes(1);
  });

  it('re-requests the chart data for a picked range without asking for vault stats again', async () => {
    render(<Analytics />);
    await screen.findByText('Weekly focus');
    fireEvent.change(screen.getByLabelText('Range'), { target: { value: '12' } });
    await waitFor(() => expect(endpoints.analytics.heatmap).toHaveBeenLastCalledWith(12));
    expect(endpoints.analytics.weeklyFocus).toHaveBeenLastCalledWith(12);
    expect(endpoints.kb.stats).toHaveBeenCalledTimes(1);
  });
});

describe('Quality tab', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({
    document_id: i + 1, title: `Note ${String(i + 1).padStart(2, '0')}`, doc_type: 'md', score: i + 1, suggestions: 0,
    components: { length: 0.5, headings: 0.5, links: 0.5, recency: 0.5, coverage: 0.5 },
  }));

  it('pages beyond 50 rows, filters by title and by score band', async () => {
    vi.mocked(endpoints.kb.quality.list).mockResolvedValue({ items } as never);
    render(<MemoryRouter><QualityList /></MemoryRouter>);

    expect(await screen.findByText('Note 01')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–50 of 60')).toBeInTheDocument();
    expect(screen.queryByText('Note 60')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('Note 60')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search notes by title'), { target: { value: 'note 07' } });
    expect(await screen.findByText('1 of 60 notes')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Note 07')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search notes by title'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Score band'), { target: { value: 'high' } });
    // Scores run 1-60, so nobody is in the 'Good' band: say so rather than show an empty table.
    expect(await screen.findByText('No notes match these filters.')).toBeInTheDocument();
  });
});
