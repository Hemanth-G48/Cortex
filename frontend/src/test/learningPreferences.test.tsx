import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { LearningPreferences } from '../components/kb/LearningPreferences';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    intel: {
      preferences: vi.fn(),
      preferenceReset: vi.fn(),
      inferenceAccept: vi.fn(),
      inferenceReject: vi.fn(),
    },
    kb: {
      preferences: { get: vi.fn(), update: vi.fn() },
    },
  },
}));

const intel = endpoints.intel as unknown as Record<string, ReturnType<typeof vi.fn>>;
const kbPrefs = endpoints.kb.preferences as unknown as { get: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };

/**
 * One view that covers the four states:
 * - depth: explicit ("Set by you")
 * - style: set before tracking ("Set before tracking", reset offered)
 * - session_length_mins: a pending inferred suggestion ("Suggested (inferred)")
 * - everything else: default
 */
function fixtureView() {
  const values = {
    depth: 'deep_dive',
    examples_vs_theory: 0.5,
    style: 'detailed',
    session_length_mins: 30,
    pomodoro_break_mins: 5,
    explanation_style: 'plain',
    onboarding_completed: false,
    work_start: '09:00',
    work_end: '21:00',
    max_daily_study_minutes: 240,
    workload_tolerance: 'medium',
    planning_mode: 'manual',
    recommendation_domains_off: [],
  };
  const dflt = () => ({ source: 'default', updated_at: null });
  return {
    values,
    provenance: {
      depth: { source: 'explicit', updated_at: '2026-12-27T00:00:00' },
      style: { source: 'unknown', updated_at: null },
      examples_vs_theory: dflt(),
      session_length_mins: dflt(),
      pomodoro_break_mins: dflt(),
      explanation_style: dflt(),
      onboarding_completed: dflt(),
      work_start: dflt(),
      work_end: dflt(),
      max_daily_study_minutes: dflt(),
      workload_tolerance: dflt(),
      planning_mode: dflt(),
      recommendation_domains_off: dflt(),
    },
    pending: [
      {
        key: 'session_length_mins',
        field: 'session_length_mins',
        old: 30,
        new: 45,
        reason: 'recent session length',
        created_at: null,
      },
    ],
  };
}

function rowFor(label: string): HTMLElement {
  const row = screen.getByText(label).closest('.st-row');
  if (!row) throw new Error(`no field row for ${label}`);
  return row as HTMLElement;
}

describe('LearningPreferences (P8-07)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    kbPrefs.get.mockResolvedValue(fixtureView());
    intel.preferenceReset.mockResolvedValue(fixtureView());
    intel.inferenceAccept.mockResolvedValue(fixtureView());
    intel.inferenceReject.mockResolvedValue(fixtureView());
    kbPrefs.update.mockResolvedValue({});
  });

  it('shows the four provenance states with labels, and the inferred suggestion as inferred', async () => {
    render(<LearningPreferences />);

    expect(await screen.findByText('Set by you')).toBeInTheDocument();
    expect(screen.getByText('Set before tracking')).toBeInTheDocument();
    expect(screen.getAllByText('Default').length).toBeGreaterThan(0);

    const suggestion = screen.getByText(/Suggested \(inferred\): 45/);
    expect(suggestion).toHaveTextContent('from recent session length');
    const pendingRow = rowFor('Preferred session length');
    expect(within(pendingRow).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    expect(within(pendingRow).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });

  it('offers reset for set-before-tracking fields and calls the reset endpoint', async () => {
    render(<LearningPreferences />);
    await screen.findByText('Set before tracking');

    const styleRow = rowFor('Answer style');
    fireEvent.click(within(styleRow).getByRole('button', { name: 'Reset to default' }));

    await waitFor(() => expect(intel.preferenceReset).toHaveBeenCalledWith('style'));
  });

  it('wires accept for a pending suggestion to the inference endpoint', async () => {
    render(<LearningPreferences />);
    await screen.findByText(/Suggested \(inferred\): 45/);
    const pendingRow = rowFor('Preferred session length');

    fireEvent.click(within(pendingRow).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(intel.inferenceAccept).toHaveBeenCalledWith('session_length_mins'));
  });

  it('wires reject for a pending suggestion to the reject endpoint', async () => {
    render(<LearningPreferences />);
    await screen.findByText(/Suggested \(inferred\): 45/);
    const pendingRow = rowFor('Preferred session length');

    fireEvent.click(within(pendingRow).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(intel.inferenceReject).toHaveBeenCalledWith('session_length_mins'));
  });

  it('saves only the fields the user changed', async () => {
    render(<LearningPreferences />);
    await screen.findByText('Set by you');

    fireEvent.click(screen.getByRole('button', { name: 'Heavy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() =>
      expect(kbPrefs.update).toHaveBeenCalledWith({ workload_tolerance: 'high' }),
    );
    expect(await screen.findByText(/Saved/)).toBeInTheDocument();
  });

  it('shows an error state with retry when the preferences fail to load', async () => {
    kbPrefs.get.mockRejectedValueOnce(new Error("network down"));
    render(<LearningPreferences />);

    // PageState's ErrorState: the plain-language title, never the raw error text.
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load");
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(kbPrefs.get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Set by you')).toBeInTheDocument();
  });
});
