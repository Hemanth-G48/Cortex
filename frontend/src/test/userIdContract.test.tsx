import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Projects } from '../pages/Projects';
import { HabitTracker } from '../pages/HabitTracker';
import { Goals } from '../pages/Goals';
import { renderInHub } from './renderInHub';
import { endpoints } from '../services/api';

// Payload shape for the write calls whose backend contract changed (user_id class and
// the PUT calls that must send the stored fields back).

const project = { id: 7, name: 'Alpha', description: null, status: 'Not started', deadline: null };

describe('Projects payloads', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('create sends the project with user_id 1', async () => {
    vi.spyOn(endpoints.projects, 'list').mockResolvedValue([] as never);
    vi.spyOn(endpoints.projects, 'summaries').mockResolvedValue({} as never);
    const create = vi.spyOn(endpoints.projects, 'create').mockResolvedValue(project as never);
    render(<MemoryRouter><Projects /></MemoryRouter>);

    fireEvent.click((await screen.findAllByRole('button', { name: '+ New Project' }))[0]);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Alpha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'Alpha', user_id: 1 });
  });

  it('edit sends the project with user_id 1 and the new name', async () => {
    vi.spyOn(endpoints.projects, 'list').mockResolvedValue([project] as never);
    vi.spyOn(endpoints.projects, 'summaries').mockResolvedValue({} as never);
    const update = vi.spyOn(endpoints.projects, 'update').mockResolvedValue(project as never);
    render(<MemoryRouter><Projects /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Alpha 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toBe(7);
    expect(update.mock.calls[0][1]).toMatchObject({ name: 'Alpha 2', user_id: 1 });
  });
});

describe('HabitTracker create payload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('create sends user_id 1', async () => {
    // The tab loads its own habit list and Overview now (shared cache), and "New Habit" lives in the hub header.
    vi.spyOn(endpoints.habits, 'list').mockResolvedValue([] as never);
    vi.spyOn(endpoints.habits, 'today').mockResolvedValue([] as never);
    vi.spyOn(endpoints.kb.today, 'overview').mockResolvedValue(null as never);
    const create = vi.spyOn(endpoints.habits, 'create').mockResolvedValue({ id: 1 } as never);
    renderInHub(<HabitTracker />, { hub: 'habits' });

    fireEvent.click((await screen.findAllByRole('button', { name: /New Habit/ }))[0]);
    fireEvent.change(screen.getByPlaceholderText('Habit name'), { target: { value: 'Read' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Habit' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'Read', user_id: 1 });
  });
});

describe('Goals progress payload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('progress update sends the stored goal fields with the new percentage', async () => {
    const goal = {
      id: 3, title: 'Read 12 books', quarter: 'Q1', year: 2026, progress_percentage: 20,
      habit_id: null, target_date: null, is_completed: false, subject_id: null, roadmap_id: null,
    };
    vi.spyOn(endpoints.goals, 'list').mockResolvedValue([goal] as never);
    const update = vi.spyOn(endpoints.goals, 'update').mockResolvedValue(goal as never);
    render(<MemoryRouter><Goals /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Increase progress' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toBe(3);
    expect(update.mock.calls[0][1]).toMatchObject({
      title: 'Read 12 books', quarter: 'Q1', year: 2026, progress_percentage: 30,
    });
  });
});
