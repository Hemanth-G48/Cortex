import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { KnowledgeGraph } from '../pages/KnowledgeGraph';
import { endpoints } from '../services/api';

// The canvas draws with WebGL, which jsdom cannot render; the text list is what this test checks.
vi.mock('../components/shared/KnowledgeGraphCanvas', () => ({
  KnowledgeGraphCanvas: () => <div data-testid="graph-canvas" />,
}));

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      graph: { list: vi.fn() },
      sources: { list: vi.fn() },
    },
  },
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname + loc.search}</div>;
}

describe('W8 accessibility: knowledge graph text alternative', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.sources.list).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.kb.graph.list).mockResolvedValue({
      nodes: [
        { id: 'doc:1', kind: 'document', label: 'hello.md', doc_type: 'md', status: 'unchanged', degree: 3 },
        { id: 'concept:1', kind: 'concept', label: 'wikilink', degree: 2 },
      ],
      edges: [],
      total_nodes: 2,
      total_edges: 0,
      truncated: false,
    } as never);
  });

  it('p7_graph_has_text_node_list', async () => {
    render(
      <MemoryRouter initialEntries={['/knowledge-graph']}>
        <Routes>
          <Route path="/knowledge-graph" element={<KnowledgeGraph />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const list = await screen.findByRole('list', { name: /Graph nodes/ });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText(/wikilink/)).toBeInTheDocument();

    // A document node opens its note, as a click on the canvas does.
    fireEvent.click(within(list).getByRole('button', { name: 'hello.md' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/knowledge-base?doc=1'));
  });
});
