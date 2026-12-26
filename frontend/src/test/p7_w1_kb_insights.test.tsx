import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { KbInsights } from '../pages/KbInsights';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => {
  const health = {
    score: 72.5,
    document_count: 10,
    edge_count: 12,
    signals: {
      orphans: { count: 0, document_ids: [] },
      dead_links: { count: 0, edges: [] },
      stale_notes: { count: 0, document_ids: [] },
      unindexed_files: { count: 0, documents: [] },
      coverage_gaps: [],
    },
  };
  return {
    endpoints: {
      kb: {
        health: vi.fn().mockResolvedValue(health),
        gaps: { all: vi.fn().mockResolvedValue({ items: [], gaps: [], threshold: 0.2, total: 0 }), concepts: vi.fn().mockResolvedValue({ items: [] }) },
        missingNotes: { list: vi.fn().mockResolvedValue({ items: [] }), generate: vi.fn(), accept: vi.fn(), dismiss: vi.fn() },
        outdated: { review: vi.fn().mockResolvedValue({ items: [] }), scan: vi.fn(), resolve: vi.fn() },
        memory: { get: vi.fn().mockResolvedValue({ items: [] }) },
      },
    },
  };
});

const suggestion = { id: 5, concept: 'Hashing', reason: 'Referenced but no note', outline: [] };

const renderPage = () =>
  render(
    <MemoryRouter>
      <KbInsights />
    </MemoryRouter>,
  );

describe('FN-29 KbInsights action failures and labels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.missingNotes.list).mockResolvedValue({ items: [suggestion] } as never);
  });

  it('p7_kb_insights_action_failure_visible', async () => {
    vi.mocked(endpoints.kb.missingNotes.dismiss).mockRejectedValueOnce(new Error('Dismiss failed on server'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));

    // Other sections also render alerts, so find this one by its message.
    const message = await screen.findByText('Dismiss failed on server');
    expect(message.closest('[role="alert"]')).not.toBeNull();
    // The suggestion is still listed: nothing was dismissed.
    expect(screen.getByText('Hashing')).toBeInTheDocument();
  });

  it('p7_kb_insights_capture_label_matches_action', async () => {
    vi.mocked(endpoints.kb.gaps.all).mockResolvedValue({
      items: [],
      gaps: [{ topic: 'cryptography', coverage: 0.1, is_gap: true }],
      threshold: 0.2,
      total: 1,
    } as never);
    renderPage();

    // The button only navigates to the Second Brain, so its name must say so.
    expect(await screen.findByRole('button', { name: 'Go to Second Brain' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Capture note/ })).not.toBeInTheDocument();
  });
});
