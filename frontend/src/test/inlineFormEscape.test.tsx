import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TaskList } from '../components/taskmanager/TaskList';
import { Projects } from '../pages/Projects';
import { Schedule } from '../pages/Schedule';

vi.mock('../services/api', () => ({
  endpoints: {
    tasks: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    kb: { dailyNotes: vi.fn().mockResolvedValue([]) },
    projects: {
      list: vi.fn().mockResolvedValue([]),
      summaries: vi.fn().mockResolvedValue({}),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    schedule: { list: vi.fn().mockResolvedValue([]), create: vi.fn(), delete: vi.fn() },
    courses: { list: vi.fn().mockResolvedValue([]) },
  },
}));

const wrap = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('inline form Escape: focus returns to the toggle that opened it', () => {
  it('Tasks "+ Add": Escape from the toggle right after the click closes the form', async () => {
    wrap(<TaskList tasks={[]} onRefresh={() => {}} />);
    const toggle = screen.getByRole('button', { name: '+ Add' });
    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.getByPlaceholderText('Task title…')).toBeInTheDocument();
    // Focus is still on the toggle (not in the field) when Escape is pressed.
    expect(toggle).toHaveFocus();
    fireEvent.keyDown(toggle, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByPlaceholderText('Task title…')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '+ Add' })).toHaveFocus();
  });

  it('Tasks "+ Add": Escape from inside the title field still closes it and returns focus to the toggle', async () => {
    wrap(<TaskList tasks={[]} onRefresh={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    const field = screen.getByPlaceholderText('Task title…');
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByPlaceholderText('Task title…')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '+ Add' })).toHaveFocus();
  });

  it('Schedule "+ New Event": Escape from the toggle right after the click closes the form', async () => {
    wrap(<Schedule />);
    const toggle = (await screen.findAllByRole('button', { name: '+ New Event' }))[0];
    toggle.focus();
    fireEvent.click(toggle);
    expect(await screen.findByLabelText('Event title')).toBeInTheDocument();
    expect(toggle).toHaveFocus();
    fireEvent.keyDown(toggle, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Event title')).not.toBeInTheDocument());
    expect((await screen.findAllByRole('button', { name: '+ New Event' }))[0]).toHaveFocus();
  });

  it('Projects "+ New Project": Escape from inside the form closes it and returns focus to the trigger', async () => {
    wrap(<Projects />);
    const trigger = (await screen.findAllByRole('button', { name: '+ New Project' }))[0];
    trigger.focus();
    fireEvent.click(trigger);
    const name = await screen.findByLabelText('Project name');
    name.focus();
    fireEvent.keyDown(name, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument());
    expect((await screen.findAllByRole('button', { name: '+ New Project' }))[0]).toHaveFocus();
  });

  it('Projects "+ New Project": Escape from the trigger right after the click closes the form', async () => {
    wrap(<Projects />);
    const trigger = (await screen.findAllByRole('button', { name: '+ New Project' }))[0];
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByLabelText('Project name');
    expect(trigger).toHaveFocus();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument());
    expect((await screen.findAllByRole('button', { name: '+ New Project' }))[0]).toHaveFocus();
  });
});
