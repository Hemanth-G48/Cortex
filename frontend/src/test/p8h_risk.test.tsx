import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { RiskSection } from '../components/today/RiskSection';
import { resetRequestCache } from '../data/testing';
import { endpoints, type IntelRiskItem } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    intel: {
      risk: vi.fn(),
      riskDismiss: vi.fn(),
      riskCorrect: vi.fn(),
    },
  },
}));

const risk = (over: Partial<IntelRiskItem> = {}): IntelRiskItem => ({
  id: 'risk:deadline_approaching:assignment:5',
  kind: 'deadline_approaching',
  target: 'assignment:5',
  title: 'Essay draft due in 2 days',
  factors: [{ name: 'days_left', value: 2, source: 'assignments:5', weight: 0.6 }],
  evidence: [{ label: 'Due date', value: '2026-12-29', source: 'assignments:5' }],
  prediction: { label: 'estimate', statement: 'About 40% chance of finishing late', method_id: 'pace-v1' },
  confidence: 0.6,
  freshness: 'fresh',
  dismissible: true,
  corrected: false,
  tier: 'risk',
  ...over,
});

describe('Academic risk (P8-04 view)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('labels evidence as facts and the prediction as an estimate, with the tier', async () => {
    vi.mocked(endpoints.intel.risk).mockResolvedValue({ items: [risk()], total: 1, as_of: '2026-12-27T00:00:00' });
    render(<RiskSection />);

    const card = await screen.findByTestId('risk-risk:deadline_approaching:assignment:5');
    expect(within(card).getByText('Risk')).toBeInTheDocument();
    expect(within(card).getByText('Evidence (facts)')).toBeInTheDocument();
    expect(within(card).getByText(/Due date: 2026-12-29/)).toBeInTheDocument();
    expect(within(card).getByText('Estimate')).toBeInTheDocument();
    expect(within(card).getByText(/About 40% chance of finishing late/)).toBeInTheDocument();
  });

  it('marks a watch-tier item as watch, not risk', async () => {
    vi.mocked(endpoints.intel.risk).mockResolvedValue({
      items: [risk({ tier: 'watch' })], total: 1, as_of: '2026-12-27T00:00:00',
    });
    render(<RiskSection />);
    const card = await screen.findByTestId('risk-risk:deadline_approaching:assignment:5');
    expect(within(card).getByText('Watch')).toBeInTheDocument();
  });

  it('shows an honest empty sentence when no risk is flagged', async () => {
    vi.mocked(endpoints.intel.risk).mockResolvedValue({ items: [], total: 0, as_of: '2026-12-27T00:00:00' });
    render(<RiskSection />);
    expect(await screen.findByText(/No academic risk flagged/)).toBeInTheDocument();
  });

  it('shows a loading state, then an error with a working retry', async () => {
    vi.mocked(endpoints.intel.risk)
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValueOnce(new Error('API 500: down'))
      .mockResolvedValueOnce({ items: [risk()], total: 1, as_of: '2026-12-27T00:00:00' });
    const { unmount } = render(<RiskSection />);
    expect(screen.getByTestId('today-risk-loading')).toBeInTheDocument();
    unmount();
    // The shared request cache would let the second mount join the first (never-resolving) request.
    resetRequestCache();

    render(<RiskSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this section');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('risk-risk:deadline_approaching:assignment:5');
  });

  it('Dismiss calls the dismiss endpoint for that risk', async () => {
    vi.mocked(endpoints.intel.risk)
      .mockResolvedValueOnce({ items: [risk()], total: 1, as_of: '2026-12-27T00:00:00' })
      .mockResolvedValueOnce({ items: [], total: 0, as_of: '2026-12-27T00:00:00' });
    vi.mocked(endpoints.intel.riskDismiss).mockResolvedValue({
      kind: 'risk', item_key: 'risk:deadline_approaching:assignment:5', status: 'dismissed', fingerprint: null, reevaluate_after: null,
    });
    render(<RiskSection />);

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss risk Essay draft due in 2 days' }));
    await waitFor(() => expect(endpoints.intel.riskDismiss).toHaveBeenCalledWith('risk:deadline_approaching:assignment:5'));
    expect(await screen.findByText(/No academic risk flagged/)).toBeInTheDocument();
  });

  it('Correct needs a note before it calls the API, then sends note and date', async () => {
    vi.mocked(endpoints.intel.risk).mockResolvedValue({ items: [risk()], total: 1, as_of: '2026-12-27T00:00:00' });
    vi.mocked(endpoints.intel.riskCorrect).mockResolvedValue({ saved: true, status: 'active', item: risk({ corrected: true }) });
    render(<RiskSection />);

    fireEvent.click(await screen.findByRole('button', { name: 'Correct Essay draft due in 2 days' }));
    const dialog = screen.getByRole('dialog', { name: /Correct: Essay draft/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Add a short note/);
    expect(endpoints.intel.riskCorrect).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Your note (required)'), { target: { value: 'Extension granted' } });
    fireEvent.change(within(dialog).getByLabelText('Corrected due date (optional)'), { target: { value: '2027-01-05' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(endpoints.intel.riskCorrect).toHaveBeenCalledWith(
      'risk:deadline_approaching:assignment:5',
      { note: 'Extension granted', due_date: '2027-01-05' },
    ));
  });
});
