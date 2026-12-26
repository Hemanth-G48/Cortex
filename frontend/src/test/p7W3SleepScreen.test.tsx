import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SleepScreen } from '../pages/SleepScreen';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    sleep: { summary: vi.fn() },
    kb: { stats: vi.fn() },
  },
}));

describe('SleepScreen page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.sleep.summary).mockReset();
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
  });

  it('p7_sleep_failed_load_visible', async () => {
    vi.mocked(endpoints.sleep.summary)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ week: [], target_hours: 8, avg_hours: null, nights_under_target: 0, last_night: null } as never);

    render(<MemoryRouter><SleepScreen /></MemoryRouter>);

    // A failed load is an error with Retry, not "Loading…" forever.
    expect(await screen.findByText('Could not load sleep data')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('sleep-empty-state')).toBeInTheDocument();
  });

  it('p7_sleep_empty_state_names_no_missing_log_location', async () => {
    vi.mocked(endpoints.sleep.summary).mockResolvedValue({ week: [], target_hours: 8, avg_hours: null, nights_under_target: 0, last_night: null } as never);

    render(<MemoryRouter><SleepScreen /></MemoryRouter>);

    // The app has no sleep-logging screen, so the copy must not send the user to one.
    expect(await screen.findByTestId('sleep-empty-state')).toHaveTextContent('No sleep logged yet.');
    expect(screen.getByTestId('sleep-empty-state')).not.toHaveTextContent(/Log bedtime/);
  });
});
