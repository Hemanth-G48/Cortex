import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import { SleepScreen } from '../pages/SleepScreen';
import { endpoints, moodApi } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    sleep: { summary: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    kb: { stats: vi.fn() },
  },
  moodApi: { analytics: vi.fn() },
}));

describe('SleepScreen page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.sleep.summary).mockReset();
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
    vi.mocked(endpoints.sleep.list).mockReset().mockResolvedValue([] as never);
    vi.mocked(moodApi.analytics).mockReset().mockResolvedValue({ total_entries: 0, distribution: [], dominant_mood: null, avg_energy: null } as never);
  });

  it('p7_sleep_failed_load_visible', async () => {
    vi.mocked(endpoints.sleep.summary)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ week: [], target_hours: 8, avg_hours: null, nights_under_target: 0, last_night: null } as never);

    renderInHub(<SleepScreen />, { hub: 'life', tab: 'sleep' });

    // A failed load is an error with Retry, not "Loading…" forever.
    expect(await screen.findByText("Couldn't load sleep data")).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('sleep-empty-state')).toBeInTheDocument();
  });

  it('p7_sleep_empty_state_names_no_missing_log_location', async () => {
    vi.mocked(endpoints.sleep.summary).mockResolvedValue({ week: [], target_hours: 8, avg_hours: null, nights_under_target: 0, last_night: null } as never);

    renderInHub(<SleepScreen />, { hub: 'life', tab: 'sleep' });

    // The tab now has its own log form, so the empty state offers it as a button; the copy still must not point at a screen that is not there.
    expect(await screen.findByTestId('sleep-empty-state')).toHaveTextContent('No sleep logged yet.');
    expect(screen.getByTestId('sleep-empty-state')).not.toHaveTextContent(/Log bedtime/);
    fireEvent.click(screen.getByTestId('sleep-empty-state').querySelector('button') as HTMLElement);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
