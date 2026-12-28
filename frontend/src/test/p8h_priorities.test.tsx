import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PrioritiesSection } from '../components/today/PrioritiesSection';
import { routeForRecommendation, readableTitle, loadErrorText } from '../hooks/useIntel';
import { endpoints, type IntelRecommendationItem } from '../services/api';

const navigateMock = vi.fn();
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigateMock,
}));

vi.mock('../services/api', () => ({
  endpoints: {
    intel: {
      recommendations: vi.fn(),
      recommendationDismiss: vi.fn(),
      recommendationRestore: vi.fn(),
    },
    kb: { recommendations: { feedback: vi.fn() } },
  },
}));

const item = (over: Partial<IntelRecommendationItem> = {}): IntelRecommendationItem => ({
  id: 'study:topic:7',
  domain: 'study',
  action: 'study',
  title: 'SQL Injection',
  reason: 'exam_proximity',
  reason_text: 'Exam in 3 days and not yet revised',
  evidence: [{ source: 'topics:7', as_of: '2026-12-20T10:00:00', freshness: 'stale', label: 'Topic mastery gate' }],
  priority: 0.8,
  rank: 1,
  expected_benefit: { text: 'Closes a gap before the exam', estimate: true },
  estimated_minutes: 25,
  deadline: '2026-12-30T00:00:00',
  confidence: 0.7,
  expires_at: '2027-01-05T00:00:00',
  reevaluate_when: 'evidence_changed',
  ...over,
});

const renderSection = () =>
  render(
    <MemoryRouter>
      <PrioritiesSection />
    </MemoryRouter>,
  );

describe('Today priorities (P8-08)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  });

  it('shows a loading state while the first fetch is pending', () => {
    vi.mocked(endpoints.intel.recommendations).mockReturnValue(new Promise(() => {}));
    renderSection();
    expect(screen.getByTestId('today-priorities-loading')).toBeInTheDocument();
  });

  it('shows each action with its reason, evidence, estimate labels and priority', async () => {
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({ items: [item()], total: 1, weights: {} });
    renderSection();

    const card = await screen.findByTestId('rec-study:topic:7');
    expect(within(card).getByText('SQL Injection')).toBeInTheDocument();
    expect(within(card).getByText(/Exam in 3 days and not yet revised/)).toBeInTheDocument();
    // Evidence labels show freshness when it is not fresh.
    expect(within(card).getByText(/Evidence: Topic mastery gate/)).toBeInTheDocument();
    expect(within(card).getByText('(stale)')).toBeInTheDocument();
    // Expected benefit is an estimate, labelled as such.
    expect(within(card).getByText(/Expected benefit \(estimate\)/)).toBeInTheDocument();
    expect(within(card).getByText('Priority 80%')).toBeInTheDocument();
    expect(within(card).getByText('≈ 25 min')).toBeInTheDocument();
    expect(within(card).getByText('Confidence 70%')).toBeInTheDocument();
    expect(within(card).getByText('Expires 2027-01-05')).toBeInTheDocument();
  });

  it('fetches the recommendation list once on mount', async () => {
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({ items: [item()], total: 1, weights: {} });
    renderSection();
    await screen.findByTestId('rec-study:topic:7');
    expect(endpoints.intel.recommendations).toHaveBeenCalledTimes(1);
    expect(endpoints.intel.recommendations).toHaveBeenCalledWith(5);
  });

  it('shows an honest empty sentence when nothing is recommended', async () => {
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({ items: [], total: 0, weights: {} });
    renderSection();
    expect(await screen.findByText(/Nothing to prioritise yet/)).toBeInTheDocument();
  });

  it('shows the error with a retry that fetches again', async () => {
    vi.mocked(endpoints.intel.recommendations)
      .mockRejectedValueOnce(new Error('API 500: boom'))
      .mockResolvedValueOnce({ items: [item()], total: 1, weights: {} });
    renderSection();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this section');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('rec-study:topic:7');
    expect(endpoints.intel.recommendations).toHaveBeenCalledTimes(2);
  });

  it('never renders a hash-like title, it shows a readable label', async () => {
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({
      items: [item({ id: 'read:doc:9', domain: 'read', title: '3f1c8a0e5b9d4e2f8a6c7d1e0b9a4c53' })], total: 1, weights: {},
    });
    renderSection();
    const card = await screen.findByTestId('rec-read:doc:9');
    expect(within(card).getByText('Untitled item')).toBeInTheDocument();
    expect(screen.queryByText(/3f1c8a0e5b9d/)).not.toBeInTheDocument();
  });

  it('shows the offline state when the browser is offline and nothing is loaded', async () => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    vi.mocked(endpoints.intel.recommendations).mockRejectedValue(new Error('Failed to fetch'));
    renderSection();
    expect(await screen.findByTestId('today-priorities-offline')).toHaveTextContent(/offline/i);
  });

  it('Dismiss calls the dismiss endpoint and the item is gone after the reload', async () => {
    vi.mocked(endpoints.intel.recommendations)
      .mockResolvedValueOnce({ items: [item()], total: 1, weights: {} })
      .mockResolvedValueOnce({ items: [], total: 0, weights: {} });
    vi.mocked(endpoints.intel.recommendationDismiss).mockResolvedValue({
      kind: 'recommendation', item_key: 'study:topic:7', status: 'dismissed', fingerprint: null, reevaluate_after: null,
    });
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss SQL Injection' }));
    await waitFor(() => expect(endpoints.intel.recommendationDismiss).toHaveBeenCalledWith('study:topic:7'));
    await waitFor(() => expect(screen.queryByTestId('rec-study:topic:7')).not.toBeInTheDocument());
    expect(screen.getByText(/All current recommendations are dismissed/)).toBeInTheDocument();
    expect(screen.getByText(/stays hidden until its evidence changes/)).toBeInTheDocument();
  });

  it('Restore calls the restore endpoint for a dismissed item', async () => {
    vi.mocked(endpoints.intel.recommendations)
      .mockResolvedValueOnce({ items: [item()], total: 1, weights: {} })
      .mockResolvedValue({ items: [item()], total: 1, weights: {} });
    vi.mocked(endpoints.intel.recommendationDismiss).mockResolvedValue({
      kind: 'recommendation', item_key: 'study:topic:7', status: 'dismissed', fingerprint: null, reevaluate_after: null,
    });
    vi.mocked(endpoints.intel.recommendationRestore).mockResolvedValue({
      kind: 'recommendation', item_key: 'study:topic:7', status: 'active', fingerprint: null, reevaluate_after: null,
    });
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss SQL Injection' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore SQL Injection' }));
    await waitFor(() => expect(endpoints.intel.recommendationRestore).toHaveBeenCalledWith('study:topic:7'));
  });

  it('Accept & start logs the acceptance and opens the practice page for the topic', async () => {
    vi.mocked(endpoints.intel.recommendations).mockResolvedValue({ items: [item()], total: 1, weights: {} });
    vi.mocked(endpoints.kb.recommendations.feedback).mockResolvedValue(undefined as never);
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Start SQL Injection' }));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/practice?topic=7'));
    expect(endpoints.kb.recommendations.feedback).toHaveBeenCalledWith('study:topic:7', 'accept');
  });
});

describe('routeForRecommendation', () => {
  it('maps each domain to the page that acts on it', () => {
    expect(routeForRecommendation(item())).toBe('/practice?topic=7');
    expect(routeForRecommendation(item({ id: 'study:project:3', domain: 'project' }))).toBe('/projects?tab=board');
    expect(routeForRecommendation(item({ id: 'deadline:workload:2026-12-30', domain: 'workload' }))).toBe('/assignments');
    expect(routeForRecommendation(item({ id: 'read:doc:4', domain: 'read' }))).toBe('/knowledge-base');
  });
});

describe('readableTitle and loadErrorText (P8-GD-A)', () => {
  it('keeps a real title and replaces a hash or uuid', () => {
    expect(readableTitle('Array vs Linked List')).toBe('Array vs Linked List');
    expect(readableTitle('3f1c8a0e5b9d4e2f8a6c7d1e0b9a4c53')).toBe('Untitled item');
    expect(readableTitle('3f1c8a0e-5b9d-4e2f-8a6c-7d1e0b9a4c53')).toBe('Untitled item');
  });

  it('maps 502, 503, 504 and network failures to the offline wording, other errors keep their message', () => {
    const offline = 'Cortex cannot reach the server. Check that it is running.';
    expect(loadErrorText(new Error('API 502: Bad Gateway'), 'x')).toEqual({ text: offline, detail: 'API 502: Bad Gateway' });
    expect(loadErrorText(new Error('API 503: x'), 'x').text).toBe(offline);
    expect(loadErrorText(new Error('API 504: x'), 'x').text).toBe(offline);
    expect(loadErrorText(new TypeError('Failed to fetch'), 'x').text).toBe(offline);
    expect(loadErrorText(new Error('API 500: boom'), 'x')).toEqual({ text: 'API 500: boom', detail: undefined });
    expect(loadErrorText('not an error', 'Failed to load today')).toEqual({ text: 'Failed to load today', detail: undefined });
  });
});
