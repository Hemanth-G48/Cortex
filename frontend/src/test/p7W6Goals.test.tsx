import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Goals } from '../pages/Goals';
import { endpoints } from '../services/api';

const goal = (progress: number) => ({
  id: 7, title: 'Read more', quarter: 'Q1', year: 2026, habit_id: null, target_date: null,
  progress_percentage: progress, is_completed: false,
});

const mockGoals = (progress: number) => {
  vi.spyOn(endpoints.goals, 'list').mockResolvedValue([goal(progress)] as never);
  vi.spyOn(endpoints.habits, 'list').mockResolvedValue([
    { id: 3, name: 'Read daily' },
  ] as never);
};

const renderGoals = () => render(<MemoryRouter><Goals /></MemoryRouter>);

describe('Goals (P7 W6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_goal_habit_picker_lists_habits', async () => {
    mockGoals(0);
    renderGoals();
    fireEvent.click(await screen.findByText('+ New Goal'));
    const picker = await screen.findByLabelText('Habit');
    expect(picker.tagName).toBe('SELECT');
    expect(screen.getByRole('option', { name: 'Read daily' })).toHaveValue('3');
  });

  it('p7_goal_progress_clamped_0_100', async () => {
    mockGoals(95);
    const update = vi.spyOn(endpoints.goals, 'update').mockResolvedValue({} as never);
    renderGoals();
    fireEvent.click(await screen.findByLabelText('Increase progress'));
    // The API replaces the whole goal: the stored fields travel with the new percentage.
    await waitFor(() => expect(update).toHaveBeenCalledWith(7, expect.objectContaining({ progress_percentage: 100, title: 'Read more', quarter: 'Q1', year: 2026 })));
  });

  it('p7_goal_year_not_nan', async () => {
    mockGoals(0);
    const create = vi.spyOn(endpoints.goals, 'create').mockResolvedValue({} as never);
    renderGoals();
    fireEvent.click(await screen.findByText('+ New Goal'));
    fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: 'Ship' } });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '' } });
    expect(screen.getByText('Create Goal')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('progress update refetches the goal so a concurrent title edit is not reverted', async () => {
    mockGoals(95);
    const fresh = { ...goal(95), title: 'Read more EDITED' };
    vi.spyOn(endpoints.goals, 'list').mockResolvedValueOnce([goal(95)] as never).mockResolvedValue([fresh] as never);
    const update = vi.spyOn(endpoints.goals, 'update').mockResolvedValue({} as never);
    renderGoals();
    fireEvent.click(await screen.findByLabelText('Increase progress'));
    await waitFor(() => expect(update).toHaveBeenCalledWith(7, expect.objectContaining({ title: 'Read more EDITED', progress_percentage: 100 })));
  });
});
