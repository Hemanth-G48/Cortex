import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LifeAreas } from '../pages/LifeAreas';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    lifeAreas: { list: vi.fn(), create: vi.fn(), delete: vi.fn(), update: vi.fn() },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><LifeAreas /></MemoryRouter>);

const area = {
  id: 1, user_id: 1, name: 'Health', satisfaction_score: 6, goal: null, description: null,
  image_url: null, progress_percent: 0, sort_order: 0, target_days: null, status: 'active',
  complete_in_days: null, total_xp_earned: 0,
};

describe('LifeAreas page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.lifeAreas.list).mockReset();
  });

  it('p7_life_areas_failed_load_not_empty', async () => {
    vi.mocked(endpoints.lifeAreas.list)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([area] as never);

    renderPage();

    // A failed load shows the error (PageState wording) and Retry, not "No life areas yet".
    expect(await screen.findByText(/Couldn't load life areas/)).toBeInTheDocument();
    expect(screen.queryByText('No life areas yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Health' })).toBeInTheDocument();
  });
});
