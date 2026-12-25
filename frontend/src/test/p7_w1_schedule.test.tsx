import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn() },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Schedule />
    </MemoryRouter>,
  );

describe('FN-32 Schedule time validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
  });

  it('p7_schedule_rejects_end_before_start', async () => {
    const { container } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '+ New Event' }));
    fireEvent.change(screen.getByPlaceholderText('Event title'), { target: { value: 'Lab' } });
    // The two time inputs, in order: start then end.
    const [start, end] = Array.from(container.querySelectorAll('input[type="time"]')) as HTMLInputElement[];

    fireEvent.change(start, { target: { value: '10:00' } });
    fireEvent.change(end, { target: { value: '09:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('End time must be after the start time.');
    expect(endpoints.schedule.create).not.toHaveBeenCalled();

    // A cleared time is not saved as an empty string.
    fireEvent.change(end, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a start and end time.');
    expect(endpoints.schedule.create).not.toHaveBeenCalled();
  });
});
