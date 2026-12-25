import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StudyHeatmap } from '../components/analytics/StudyHeatmap';

describe('Analytics heatmap overlay label (DS-5)', () => {
  it('p7_analytics_overlay_labelled_today_only', () => {
    render(<StudyHeatmap days={[{ date: '2026-12-25', minutes: 30 }]} habitDays={new Set()} noteDays={new Set(['2026-12-25'])} />);
    // The notes feed is day-scoped, so the overlay count must say it covers today only.
    expect(screen.getByText(/1 daily notes \(today only\)/)).toBeInTheDocument();
  });
});
