import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EmptyState } from '../components/shared/EmptyState';

// The real hook fetches /api/kb/stats; keep this test off the network.
vi.mock('../hooks/useVaultStatus', () => ({
  useVaultStatus: () => ({ documentCount: 5, loading: false, error: false, refresh: () => {} }),
}));

describe('EmptyState error state', () => {
  it('p7_error_state_has_retry', () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <EmptyState icon="⚠️" title="Could not load" message="Try again." onRetry={onRetry} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
