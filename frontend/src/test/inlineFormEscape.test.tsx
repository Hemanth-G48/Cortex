import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TaskList } from '../components/taskmanager/TaskList';
import { Schedule } from '../pages/Schedule';
import { renderE3 } from './e3Harness';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn(), content: vi.fn() },
  },
}));
vi.mock('../components/layout/Header', () => ({ Header: () => null }));
vi.mock('../components/timetable/TimetableGrid', () => ({ TimetableGrid: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
  vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
});

describe('inline forms close on Escape and return focus to their toggle', () => {
  it('Tasks add form', async () => {
    render(<TaskList tasks={[]} onRefresh={() => {}} />);
    const add = screen.getByRole('button', { name: '+ Add' });
    fireEvent.click(add);
    const input = screen.getByPlaceholderText('Task title…');
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByPlaceholderText('Task title…')).not.toBeInTheDocument();
    expect(add).toHaveFocus();
  });

  // DOCUMENT CHANGE: the timetable form is now a Dialog opened from the hub header ("New event"),
  // not an inline form: Escape closes it and focus returns to the button that opened it.
  it('Schedule new event dialog', async () => {
    renderE3(<Schedule />, { hub: 'courses', tab: 'timetable' });
    const toggle = (await screen.findAllByRole('button', { name: 'New event' }))[0];
    toggle.focus();
    fireEvent.click(toggle);
    const input = await screen.findByRole('textbox', { name: /Event title/ });
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /Event title/ })).not.toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: 'New event' })[0]).toHaveFocus();
  });
});
