import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TaskList } from '../components/taskmanager/TaskList';
import { Schedule } from '../pages/Schedule';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    schedule: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn() },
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

  it('Schedule new event form', async () => {
    render(
      <MemoryRouter>
        <Schedule />
      </MemoryRouter>,
    );
    const toggle = await screen.findByRole('button', { name: '+ New Event' });
    fireEvent.click(toggle);
    const input = screen.getByRole('textbox', { name: 'Event title' });
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Event title' })).not.toBeInTheDocument());
    expect(toggle).toHaveFocus();
  });
});
