import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/shared/Toast';
import { ConfirmProvider } from '../design/ui';
import { ApiError } from '../data/errors';
import { resetRequestCache } from '../data/testing';
import { Rewards } from '../pages/Rewards';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    rewards: {
      list: vi.fn(),
      claimed: vi.fn(),
      claim: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    characters: { get: vi.fn().mockResolvedValue({ id: 1, xp: 500 }) },
    questCentre: { board: vi.fn().mockResolvedValue({ quests: {}, missions: {}, characters: { total_xp: 500 } }) },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<ToastProvider><ConfirmProvider><MemoryRouter><Rewards /></MemoryRouter></ConfirmProvider></ToastProvider>);

const reward = {
  id: 1, user_id: 1, title: 'Coffee break', description: null, xp_cost: 50, category: 'Treat',
  image_url: null, is_available: true, claimed_date: null, created_at: null,
};

describe('Rewards page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRequestCache();
    vi.mocked(endpoints.rewards.list).mockReset();
    vi.mocked(endpoints.rewards.claimed).mockReset();
  });

  it('p7_rewards_partial_failure_not_empty', async () => {
    vi.mocked(endpoints.rewards.claimed).mockResolvedValue([] as never);
    vi.mocked(endpoints.rewards.list)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([reward] as never);

    renderPage();

    // The available list failed: it must not read as "No rewards available right now."
    expect(await screen.findByText(/Couldn't load available rewards/)).toBeInTheDocument();
    expect(screen.queryByText('No rewards available right now.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Coffee break')).toBeInTheDocument();
  });
});

describe('Rewards claim result notice (DS-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRequestCache();
    vi.mocked(endpoints.rewards.list).mockResolvedValue([reward] as never);
    vi.mocked(endpoints.rewards.claimed).mockResolvedValue([] as never);
  });

  it('p7_rewards_claim_success_uses_success_notice', async () => {
    vi.mocked(endpoints.rewards.claim).mockResolvedValue({} as never);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Claim' }));
    // Claiming spends XP, so it asks first and states the cost.
    fireEvent.click(await screen.findByRole('button', { name: 'Claim for 50 XP' }));
    const msg = await screen.findByText('Reward claimed!');
    expect(msg.closest('.toast')).toHaveClass('toast-success');
  });

  it('p7_rewards_claim_failure_uses_error_notice', async () => {
    vi.mocked(endpoints.rewards.claim).mockRejectedValue(new ApiError({ kind: 'http', status: 400, detail: 'Not enough XP', method: 'POST', message: 'API 400: Not enough XP' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Claim' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Claim for 50 XP' }));
    const msg = await screen.findByText(/Not enough XP/);
    expect(msg.closest('.toast')).toHaveClass('toast-error');
  });
});
