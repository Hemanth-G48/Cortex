import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';

vi.mock('../components/layout/Header', () => ({ Header: () => null }));
vi.mock('../components/timetable/TimetableGrid', () => ({ TimetableGrid: () => null }));

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn() },
  },
}));

describe('W8 accessibility: Schedule form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
  });

  it('p7_form_fields_have_labels', async () => {
    render(
      <MemoryRouter>
        <Schedule />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: /New Event/ })[0]).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: /New Event/ })[0]);

    expect(screen.getByLabelText('Event title')).toBeInTheDocument();
    expect(screen.getByLabelText('Day of week')).toBeInTheDocument();
    expect(screen.getByLabelText('Start time')).toBeInTheDocument();
    expect(screen.getByLabelText('End time')).toBeInTheDocument();
    expect(screen.getByLabelText('Event type')).toBeInTheDocument();
    expect(screen.getByLabelText('Location (optional)')).toBeInTheDocument();
  });
});
