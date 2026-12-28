import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Analytics } from '../pages/Analytics';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      stats: vi.fn(),
      dailyNotes: { today: vi.fn() },
    },
    habits: { calendar: vi.fn() },
    analytics: {
      summary: vi.fn(),
      weeklyFocus: vi.fn(),
      heatmap: vi.fn(),
    },
    grades: { gpa: vi.fn(), list: vi.fn() },
  },
}));

describe('Analytics page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
    vi.mocked(endpoints.kb.dailyNotes.today).mockResolvedValue(null as never);
    vi.mocked(endpoints.analytics.summary).mockResolvedValue({
      total_focus_minutes: 0, weekly_focus_minutes: 0, completed_assignments: 0,
      total_assignments: 0, completion_rate: 0, gpa: null, total_xp: 0, level: 1, current_streak: 0,
    } as never);
    vi.mocked(endpoints.analytics.weeklyFocus).mockResolvedValue([] as never);
    vi.mocked(endpoints.grades.gpa).mockResolvedValue({ gpa: null, courses: [] } as never);
    vi.mocked(endpoints.grades.list).mockResolvedValue([] as never);
  });

  it('p7_analytics_failed_habit_calendar_visible', async () => {
    vi.mocked(endpoints.habits.calendar).mockRejectedValue(new Error('down'));
    vi.mocked(endpoints.analytics.heatmap).mockRejectedValue(new Error('down'));

    render(<Analytics />);

    // A failed habit calendar is said out loud, not silently shown as no habit days.
    expect(await screen.findByText(/Habit calendar could not be loaded/)).toBeInTheDocument();
    // A failed heatmap must not be labelled as a "last 8 weeks" window.
    expect(screen.queryByText(/last 8 weeks/)).not.toBeInTheDocument();
    // The failed section is an error state with Retry, not an empty chart.
    expect(screen.getByText("Couldn't load focus heatmap")).toBeInTheDocument();
  });
});
