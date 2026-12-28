import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ErrorState } from '../design/ui';

// Stage I: the legacy shared EmptyState (and its onRetry) was deleted; the error state with Retry is the design ErrorState.
describe('ErrorState error state', () => {
  it('p7_error_state_has_retry', () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Could not load" message="Try again." onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
