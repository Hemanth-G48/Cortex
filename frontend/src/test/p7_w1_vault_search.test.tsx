import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { VaultSearch } from '../pages/VaultSearch';
import { endpoints } from '../services/api';
import { ApiError } from '../data/errors';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 2 }),
      search: { run: vi.fn(), feedback: vi.fn(), events: vi.fn(), purge: vi.fn() },
    },
  },
}));

const hit = (title: string, chunk: number) => ({
  chunk_id: chunk,
  document_id: chunk,
  seq: 0,
  title,
  snippet: `${title} snippet`,
  score: 0.9,
  mode: 'hybrid',
  source_path: `${title}.md`,
  heading_path: null,
  doc_type: 'md',
  doc_date: null,
  char_start: 0,
  char_end: 10,
  sources: ['fts'],
});

const page = (query: string, items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  page_size: 10,
  mode: 'hybrid',
  original_query: query,
  expanded_query: query,
});

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/vault-search" element={<VaultSearch />} />
      </Routes>
    </MemoryRouter>,
  );

describe('FN-28 VaultSearch stale and failed searches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_vault_search_ignores_stale_response', async () => {
    let resolveAlpha: (v: unknown) => void = () => {};
    vi.mocked(endpoints.kb.search.run).mockImplementation((q: string) => {
      if (q === 'alpha') return new Promise((r) => { resolveAlpha = r; }) as never;
      return Promise.resolve(page('beta', [hit('Zeta note', 2)])) as never;
    });
    renderAt('/vault-search?q=alpha');

    // Change the query while the "alpha" request is still in flight.
    await waitFor(() => expect(endpoints.kb.search.run).toHaveBeenCalledWith('alpha', expect.anything()));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search query' }), { target: { value: 'beta' } });
    await waitFor(() => expect(endpoints.kb.search.run).toHaveBeenCalledWith('beta', expect.anything()), { timeout: 2000 });
    expect(await screen.findByText('Zeta note')).toBeInTheDocument();

    // The slow "alpha" answer arrives last and must not replace the newer results.
    resolveAlpha(page('alpha', [hit('Gamma note', 1)]));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('Zeta note')).toBeInTheDocument();
    expect(screen.queryByText('Gamma note')).not.toBeInTheDocument();
  });

  it('p7_vault_search_error_is_not_no_matches', async () => {
    vi.mocked(endpoints.kb.search.run).mockRejectedValue(new ApiError({ kind: 'http', status: 400, detail: 'Search service down', message: 'API 400: Search service down' }));
    renderAt('/vault-search?q=alpha');

    expect(await screen.findByText('Search service down')).toBeInTheDocument();
    expect(screen.queryByText('No matches')).not.toBeInTheDocument();
    expect(screen.getByText('Search failed')).toBeInTheDocument();
  });
});
