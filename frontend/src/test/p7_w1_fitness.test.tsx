import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Fitness } from '../pages/Fitness';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    fitness: {
      workouts: vi.fn(),
      goals: vi.fn(),
      createWorkout: vi.fn(),
      createGoal: vi.fn(),
      updateGoal: vi.fn(),
    },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Fitness />
    </MemoryRouter>,
  );

describe('FN-25 Fitness inputs and partial failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.fitness.workouts).mockResolvedValue([] as never);
    vi.mocked(endpoints.fitness.goals).mockResolvedValue([] as never);
  });

  it('p7_fitness_blank_number_rejected', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '+ Log Workout' }));

    fireEvent.change(screen.getByPlaceholderText('Minutes'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Minutes must be a whole number above 0.');
    expect(endpoints.fitness.createWorkout).not.toHaveBeenCalled();
  });

  it('p7_fitness_partial_failure_not_empty', async () => {
    vi.mocked(endpoints.fitness.workouts).mockRejectedValue(new Error('500'));
    renderPage();

    // Goals loaded fine; the workout history failed. It must not read as "no workouts".
    expect(await screen.findByText('Could not load your workouts.')).toBeInTheDocument();
    expect(screen.queryByText('No workouts yet')).not.toBeInTheDocument();
    expect(screen.getByText('No fitness goals yet')).toBeInTheDocument();
  });
});
