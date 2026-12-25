import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProgressBars } from '../components/widgets/ProgressBars';

// The app's weeks start on Monday (StudyHeatmap, AcademicCalendar, MiniCalendar).
const weekValue = () => screen.getByText('Week').parentElement?.querySelector('.pb-value')?.textContent;

describe('ProgressBars week progress (W3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('p7_week_progress_monday_aligned', () => {
    vi.useFakeTimers();

    // Monday: no part of the Monday-start week has elapsed yet.
    vi.setSystemTime(new Date(2026, 11, 21, 12, 0, 0));
    const { unmount } = render(<ProgressBars />);
    expect(weekValue()).toBe('0%');
    unmount();

    // Sunday: the last day of the Monday-start week, so 6 of 7 days have elapsed.
    vi.setSystemTime(new Date(2026, 11, 27, 12, 0, 0));
    render(<ProgressBars />);
    expect(weekValue()).toBe('86%');
  });
});
