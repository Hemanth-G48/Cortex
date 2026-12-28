import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderInHub } from './renderInHub';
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

// The Log workout / New goal buttons live in the hub header, so render inside Page at the Workouts view URL.
const renderPage = () => renderInHub(<Fitness />, { hub: 'life', tab: 'fitness', view: 'workouts' });

describe('FN-25 Fitness inputs and partial failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.fitness.workouts).mockResolvedValue([] as never);
    vi.mocked(endpoints.fitness.goals).mockResolvedValue([] as never);
  });

  it('p7_fitness_blank_number_rejected', async () => {
    renderPage();
    fireEvent.click(await screen.findAllByRole('button', { name: 'Log workout' }).then((b) => b[0]));

    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log' }));

    expect(await screen.findByText('Minutes must be a whole number above 0.')).toBeInTheDocument();
    expect(screen.getByLabelText('Minutes')).toBeInvalid();
    expect(endpoints.fitness.createWorkout).not.toHaveBeenCalled();
  });

  it('p7_fitness_partial_failure_not_empty', async () => {
    vi.mocked(endpoints.fitness.workouts).mockRejectedValue(new Error('500'));
    renderPage();

    // Goals loaded fine; the workout history failed. It must not read as "no workouts".
    expect(await screen.findByText("Couldn't load your workouts")).toBeInTheDocument();
    expect(screen.queryByText('No workouts yet')).not.toBeInTheDocument();
    expect(screen.getByText('No fitness goals yet')).toBeInTheDocument();
  });
});
