import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TimeTrackerBars } from '../components/analytics/TimeTrackerBars';
import { StudyHeatmap } from '../components/analytics/StudyHeatmap';
import { PerformanceWidget } from '../components/vault/PerformanceWidget';
import { FocusBoardSection } from '../components/automation/FocusBoardSection';
import { FhHabitHeatmaps } from '../components/fitnesshub/FhHabitHeatmaps';
import type { WeeklyFocus } from '../services/api';

const { printed } = vi.hoisted(() => ({ printed: [] as string[] }));

vi.mock('jspdf', () => {
  class FakeJsPDF {
    text(t: string | string[]) {
      if (typeof t === 'string') printed.push(t);
      return this;
    }
    splitTextToSize(t: string) { return [t]; }
    setFillColor() { return this; }
    rect() { return this; }
    setTextColor() { return this; }
    setFont() { return this; }
    setFontSize() { return this; }
    addPage() { return this; }
    save() { return this; }
  }
  return { jsPDF: FakeJsPDF };
});

describe('singular count copy', () => {
  it('TimeTrackerBars says "1 active week", not "1 active weeks"', () => {
    const data: WeeklyFocus[] = [
      { week: '2026-12-21', label: '2026-12-21', minutes: 90 },
      { week: '2026-12-28', label: '2026-12-28', minutes: 0 },
    ];
    const { container } = render(<TimeTrackerBars data={data} />);
    expect(container).toHaveTextContent('90 minutes of focused work across 1 active week');
    expect(container).not.toHaveTextContent('1 active weeks');
  });

  it('TimeTrackerBars keeps the plural for several weeks', () => {
    const data: WeeklyFocus[] = [
      { week: '2026-12-21', label: '2026-12-21', minutes: 90 },
      { week: '2026-12-28', label: '2026-12-28', minutes: 30 },
    ];
    const { container } = render(<TimeTrackerBars data={data} />);
    expect(container).toHaveTextContent('across 2 active weeks');
  });

  it('StudyHeatmap pluralises active days, habit-log days and daily notes', () => {
    const { container } = render(
      <StudyHeatmap
        days={[{ date: '2026-12-21', minutes: 45 }]}
        habitDays={new Set(['2026-12-21'])}
        noteDays={new Set(['2026-12-21'])}
      />,
    );
    expect(container).toHaveTextContent('1 active day · 45 min total · 1 habit-log day · 1 daily note (today only)');
    expect(container).not.toHaveTextContent('1 active days');
  });

  it('PerformanceWidget pluralises one overdue task and a peak of one day', () => {
    render(
      <PerformanceWidget
        date="Tue"
        overdueTasks={0}
        overdueLastWeek={1}
        streakGraph={[
          { date: '2026-12-01', streak_length: 1 },
          { date: '2026-12-02', streak_length: 0 },
        ]}
      />,
    );
    expect(screen.getByText('You have 1 task overdue last week')).toBeInTheDocument();
    expect(screen.queryByText(/1 tasks overdue/)).toBeNull();
    expect(screen.getByRole('img', { name: 'Last month streak trend, peak 1 day' })).toBeInTheDocument();
  });

  it('FocusBoardSection says "exam in 1 day"', () => {
    const board = {
      subjects: [],
      at_risk_count: 0,
      exam_approaching: [],
      total_subjects: 1,
      recommendations: [{
        topic_id: 7,
        topic_name: 'Factorising',
        ready: true,
        reasons: { weakness: 0.5, due_reviews: 0.2, concept_gaps: 0.1, exam_proximity: 0.9 },
        subject_readiness: { readiness: 0.4, at_risk: false, exam_days_until: 1 },
      }],
    };
    const request = { data: board, error: null, status: 'ready', isFetching: false, reload: () => {}, mutate: () => {} };
    render(
      <MemoryRouter>
        <FocusBoardSection request={request as never} startingId={null} onStart={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/exam in 1 day\b/)).toBeInTheDocument();
    expect(screen.queryByText(/exam in 1 days/)).toBeNull();
  });

  it('FhHabitHeatmaps says "1 day completed" in visible text and the aria-label', () => {
    const habit = {
      id: 1,
      name: 'Workout',
      goal: 'Every day',
      days_completed: 1,
      percent: 2,
      heatmap_7x7: Array.from({ length: 49 }, (_, i) => ({
        date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
        completed: i === 0,
        count: i === 0 ? 1 : 0,
      })),
    };
    render(<FhHabitHeatmaps habits={[habit]} onChanged={() => {}} />);
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === '1 day completed')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Workout: 1 day completed in the last 49 days' })).toBeInTheDocument();
  });

  it('exportStudyPlanToPDF writes "1 week" for a one-week plan', async () => {
    const { exportStudyPlanToPDF } = await import('../utils/pdfExport');
    printed.length = 0;
    await exportStudyPlanToPDF('Math', null, [{ week: 1, topic: 'Limits', tasks: ['Read ch 1'] }]);
    expect(printed).toContain('1 week');
    expect(printed).not.toContain('1 weeks');
  });
});
