import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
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

describe('Fitness load state and local dates (phase 7, F-C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.fitness.workouts).mockResolvedValue([] as never);
    vi.mocked(endpoints.fitness.goals).mockResolvedValue([] as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('p7_fitness_both_loads_fail_not_empty', async () => {
    vi.mocked(endpoints.fitness.workouts).mockRejectedValue(new Error('500'));
    vi.mocked(endpoints.fitness.goals).mockRejectedValue(new Error('500'));
    renderPage();

    // Both lists failed: the page must say so, not show "no workouts" or "no goals".
    expect(await screen.findByText("Couldn't load your workouts")).toBeInTheDocument();
    expect(screen.getByText("Couldn't load your goals")).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2);
    expect(screen.queryByText('No workouts yet')).not.toBeInTheDocument();
    expect(screen.queryByText('No fitness goals yet')).not.toBeInTheDocument();
  });

  it('p7_fitness_default_date_is_local', async () => {
    // 00:30 on 25 Dec in IST. In UTC this instant is still 24 Dec.
    vi.stubEnv('TZ', 'Asia/Calcutta');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:30:00+05:30'));
    renderPage();

    fireEvent.click(await screen.findAllByRole('button', { name: 'Log workout' }).then((b) => b[0]));
    const dateInput = screen.getByLabelText('Date') as HTMLInputElement;
    expect(dateInput.value).toBe('2026-12-25');
  });

  it('goal progress update refetches the goal so a concurrent edit is not reverted', async () => {
    const stale = { id: 5, name: 'Run', target: 10, unit: 'km', current: 2 };
    vi.mocked(endpoints.fitness.goals)
      .mockResolvedValueOnce([stale] as never)
      .mockResolvedValue([{ ...stale, name: 'Run EDITED' }] as never);
    vi.mocked(endpoints.fitness.updateGoal).mockResolvedValue({} as never);
    renderPage();

    fireEvent.click(await screen.findByLabelText('Increase progress for Run'));
    await waitFor(() =>
      expect(endpoints.fitness.updateGoal).toHaveBeenCalledWith(5, expect.objectContaining({ name: 'Run EDITED', current: 3 })),
    );
  });
});
