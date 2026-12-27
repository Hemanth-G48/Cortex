import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn(), content: vi.fn() },
  },
}));

describe('FN-32 Schedule time validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
  });

  it('p7_schedule_rejects_end_before_start', async () => {
    renderE3(<Schedule />, { hub: 'courses', tab: 'timetable' });
    // The new-event action lives in the hub header (the tab itself is header-less).
    fireEvent.click((await screen.findAllByRole('button', { name: 'New event' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New event' });
    fireEvent.change(within(dialog).getByLabelText(/Event title/), { target: { value: 'Lab' } });
    const start = within(dialog).getByLabelText('Start time');
    const end = within(dialog).getByLabelText('End time');

    fireEvent.change(start, { target: { value: '10:00' } });
    fireEvent.change(end, { target: { value: '09:00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add event' }));
    expect(await within(dialog).findByText('End time must be after the start time.')).toBeInTheDocument();
    expect(endpoints.schedule.create).not.toHaveBeenCalled();

    // A cleared time is not saved as an empty string.
    fireEvent.change(end, { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add event' }));
    expect(await within(dialog).findByText('Pick a start and end time.')).toBeInTheDocument();
    expect(endpoints.schedule.create).not.toHaveBeenCalled();
  });
});
