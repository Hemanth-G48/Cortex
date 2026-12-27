import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn(), content: vi.fn() },
  },
}));

describe('W8 accessibility: Schedule form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
  });

  it('p7_form_fields_have_labels', async () => {
    renderE3(<Schedule />, { hub: 'courses', tab: 'timetable' });
    fireEvent.click((await screen.findAllByRole('button', { name: 'New event' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New event' });

    expect(within(dialog).getByLabelText(/Event title/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Day of week')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Start time')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('End time')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Event type')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Location (optional)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Course/)).toBeInTheDocument();
  });
});
