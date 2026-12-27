import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PrioritiesSection } from '../components/today/PrioritiesSection';
import { endpoints } from '../services/api';

// W-L(3): the Today Restore control lists dismissals from the server, so it works after a reload.

vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => vi.fn(),
}));

vi.mock('../services/api', () => ({
  endpoints: {
    intel: {
      recommendations: vi.fn(),
      recommendationDismiss: vi.fn(),
      recommendationRestore: vi.fn(),
      recommendationsDismissed: vi.fn(),
    },
    kb: { recommendations: { feedback: vi.fn() } },
  },
}));

const dismissedItem = {
  id: 'study:topic:7',
  title: 'SQL Injection',
  domain: 'study',
  dismissed_at: '2026-12-26T09:00:00',
  reevaluate_after: '2027-01-05T00:00:00',
  reevaluate_when: 'evidence_changed' as const,
};

const renderSection = () =>
  render(
    <MemoryRouter>
      <PrioritiesSection />
    </MemoryRouter>,
  );

describe('Today restore after reload (W-L)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({ items: [], total: 0, weights: {} });
  });

  it('lists the server dismissals on a fresh page load, with Restore', async () => {
    vi.mocked(endpoints.intel.recommendationsDismissed).mockResolvedValue({ items: [dismissedItem], total: 1 });
    renderSection();

    expect(await screen.findByRole('button', { name: 'Restore SQL Injection' })).toBeInTheDocument();
    expect(screen.getByText(/All current recommendations are dismissed/)).toBeInTheDocument();
    expect(screen.getByText(/Dismissed, hidden until their evidence changes \(1\)/)).toBeInTheDocument();
  });

  it('Restore calls the endpoint and the item leaves the list after the reload', async () => {
    vi.mocked(endpoints.intel.recommendationsDismissed)
      .mockResolvedValueOnce({ items: [dismissedItem], total: 1 })
      .mockResolvedValue({ items: [], total: 0 });
    vi.mocked(endpoints.intel.recommendationRestore).mockResolvedValue({
      kind: 'recommendation', item_key: 'study:topic:7', status: 'active', fingerprint: null, reevaluate_after: null,
    });
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Restore SQL Injection' }));
    await waitFor(() => expect(endpoints.intel.recommendationRestore).toHaveBeenCalledWith('study:topic:7'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore SQL Injection' })).not.toBeInTheDocument());
  });

  it('a restored item stays hidden while the server list is still stale', async () => {
    // The same stale response every time: the restored item must not reappear before the reload changes.
    vi.mocked(endpoints.intel.recommendationsDismissed).mockResolvedValue({ items: [dismissedItem], total: 1 });
    vi.mocked(endpoints.intel.recommendationRestore).mockResolvedValue({
      kind: 'recommendation', item_key: 'study:topic:7', status: 'active', fingerprint: null, reevaluate_after: null,
    });
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Restore SQL Injection' }));
    await waitFor(() => expect(endpoints.intel.recommendationRestore).toHaveBeenCalledWith('study:topic:7'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore SQL Injection' })).not.toBeInTheDocument());
    expect(screen.queryByText(/Dismissed, hidden until/)).not.toBeInTheDocument();
  });
});
