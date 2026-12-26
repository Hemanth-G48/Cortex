import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TaskList } from '../components/taskmanager/TaskList';

const create = vi.fn().mockResolvedValue({});

vi.mock('../services/api', () => ({
  endpoints: {
    tasks: {
      create: (...args: unknown[]) => create(...args),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
    kb: { dailyNotes: { completeTask: vi.fn().mockResolvedValue({}) } },
  },
}));

const existing = [
  { id: 1, title: 'Read chapter 3', status: 'Not started', priority_tag: 'High', subject_tag: null, priority_quadrant: null, due_date: null, user_id: 1, project_id: null },
];

const addTask = (title: string) => {
  fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
  fireEvent.change(screen.getByPlaceholderText('Task title…'), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};

describe('PROD-4 duplicate task warning', () => {
  beforeEach(() => {
    create.mockClear();
  });

  it('p7_task_create_warns_on_same_title_and_date', async () => {
    render(<TaskList tasks={existing} onRefresh={vi.fn()} />);

    addTask('  read CHAPTER 3 ');
    // First Save warns and does not create (warning, not a block: second Save goes through).
    expect(await screen.findByRole('alert')).toHaveTextContent(/already exists/i);
    expect(create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ title: 'read CHAPTER 3' });
  });

  it('creates without a warning when the title is different', async () => {
    render(<TaskList tasks={existing} onRefresh={vi.fn()} />);

    addTask('Read chapter 4');
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/already exists/i)).not.toBeInTheDocument();
  });
});
