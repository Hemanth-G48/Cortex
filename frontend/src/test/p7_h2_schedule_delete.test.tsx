import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn(), content: vi.fn() },
  },
}));

describe('N-03 schedule Delete buttons are named by their row', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([
      { id: 1, title: 'Morning run', day_of_week: 0, start_time: '07:00', end_time: '07:30', event_type: 'fitness' },
      { id: 2, title: 'Chemistry lab', day_of_week: 1, start_time: '13:00', end_time: '15:00', event_type: 'class' },
    ] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
  });

  it('gives each Delete button the title of its own row', async () => {
    renderE3(<Schedule />, { hub: 'courses', tab: 'timetable' });
    expect(await screen.findByRole('button', { name: 'Delete Morning run' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Chemistry lab' })).toBeTruthy();
  });
});
