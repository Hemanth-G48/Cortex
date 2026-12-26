import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Goals } from '../pages/Goals';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    goals: {
      list: vi.fn(),
      create: vi.fn(),
      complete: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    habits: { list: vi.fn() },
    kb: { reflections: { create: vi.fn() } },
  },
}));

const goal = {
  id: 3,
  title: 'Finish OS course',
  quarter: 'Q1',
  year: 2026,
  habit_id: null,
  target_date: null,
  is_completed: false,
  progress_percentage: 20,
} as never;

describe('W8 accessibility: Goals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.goals.list).mockResolvedValue([goal]);
    vi.mocked(endpoints.habits.list).mockResolvedValue([]);
  });

  const renderGoals = () =>
    render(
      <MemoryRouter>
        <Goals />
      </MemoryRouter>,
    );

  it('p7_form_fields_have_labels', async () => {
    renderGoals();
    await waitFor(() => expect(screen.getByText('Finish OS course')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /New Goal/ }));

    expect(screen.getByLabelText('Goal title')).toBeInTheDocument();
    expect(screen.getByLabelText('Quarter')).toBeInTheDocument();
    expect(screen.getByLabelText('Year')).toBeInTheDocument();
    expect(screen.getByLabelText('Habit')).toBeInTheDocument();
    expect(screen.getByLabelText('Target date')).toBeInTheDocument();
  });

  it('p7_icon_buttons_have_accessible_name', async () => {
    renderGoals();
    await waitFor(() => expect(screen.getByText('Finish OS course')).toBeInTheDocument());

    // The delete icon button is named for the goal it removes.
    expect(screen.getByRole('button', { name: 'Delete goal Finish OS course' })).toBeInTheDocument();
  });
});
