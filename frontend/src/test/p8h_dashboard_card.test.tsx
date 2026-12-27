import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IntelSummaryCard } from '../components/dashboard/IntelSummaryCard';
import type { IntelRecommendationItem, IntelRiskList } from '../services/api';
import type { Source } from '../hooks/useDashboardData';

vi.mock('../services/api', () => ({ endpoints: {} }));

const rec = (n: number): IntelRecommendationItem => ({
  id: `study:topic:${n}`, domain: 'study', action: 'study', title: `Topic ${n}`, reason: 'exam_proximity',
  reason_text: `Reason ${n}`, evidence: [{ source: `topics:${n}`, as_of: null, freshness: 'fresh', label: 'Gate' }],
  priority: 0.5, rank: n, expected_benefit: { text: 'x', estimate: true }, estimated_minutes: 20, deadline: null,
  confidence: 0.5, expires_at: '2027-01-01T00:00:00', reevaluate_when: 'expires',
});

const src = <T,>(data: T | null, status: Source<T>['status'] = 'ok', reload = vi.fn()): Source<T> => ({ data, status, reload });
const none = <T,>(): Source<T> => src<T>(null, 'loading');

const riskList = (total: number): IntelRiskList => ({ items: [], total, as_of: '2026-12-27T00:00:00' });

const renderCard = (recs: Source<IntelRecommendationItem[]>, risk: Source<IntelRiskList>) =>
  render(<MemoryRouter><IntelSummaryCard recommendations={recs} risk={risk} /></MemoryRouter>);

describe('Dashboard Phase 8 summary card (P8-08, decision 13)', () => {
  it('shows the top three priorities and the risk count, and links to Today', () => {
    renderCard(src([rec(1), rec(2), rec(3), rec(4)]), src(riskList(2)));
    expect(screen.getByTestId('dashboard-risk-count')).toHaveTextContent('Academic risk flagged: 2');
    expect(screen.getByText('Topic 1')).toBeInTheDocument();
    expect(screen.getByText('Topic 3')).toBeInTheDocument();
    expect(screen.queryByText('Topic 4')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open My Day/ })).toHaveAttribute('href', '/today');
  });

  it('shows loading while the dashboard sources are pending', () => {
    renderCard(none<IntelRecommendationItem[]>(), none<IntelRiskList>());
    expect(screen.getByTestId('dashboard-intel-loading')).toBeInTheDocument();
  });

  it('shows an error with a retry that reloads both sources', () => {
    const reloadRecs = vi.fn();
    const reloadRisk = vi.fn();
    renderCard(
      src<IntelRecommendationItem[]>(null, 'error', reloadRecs),
      src<IntelRiskList>(null, 'error', reloadRisk),
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry priorities and risk' }));
    expect(reloadRecs).toHaveBeenCalledTimes(1);
    expect(reloadRisk).toHaveBeenCalledTimes(1);
  });

  it('shows an honest empty sentence when there is nothing to prioritise or flag', () => {
    renderCard(src([]), src(riskList(0)));
    expect(screen.getByText('Nothing to prioritise or flag yet.')).toBeInTheDocument();
  });
});
