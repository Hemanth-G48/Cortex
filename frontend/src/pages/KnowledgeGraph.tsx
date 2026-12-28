import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { Button, EmptyState, ErrorState, FilterBar, SearchInput, SectionHeader, Select, Skeleton } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { KIND_COLORS } from '../components/shared/graphConstants';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import '../components/kb/secondBrain.css';

// sigma and graphology are ~160 KB; they load only when the graph is actually drawn.
const KnowledgeGraphCanvas = lazy(() => import('../components/shared/KnowledgeGraphCanvas').then((m) => ({ default: m.KnowledgeGraphCanvas })));

const RELATION_LABELS = ['WIKILINK', 'BACKLINK', 'MENTIONS', 'RELATED', 'SHARES_CONCEPT', 'DUPLICATE_OF'];

const INITIAL_LIMIT = 200;
const EXPANDED_LIMIT = 1000;
const DEBOUNCE_MS = 300;

/** Explorer for the links between documents, concepts and tags. */
export const KnowledgeGraph = () => {
  const navigate = useNavigate();

  const [sourceFilter, setSourceFilter] = useState('');
  const [relationFilter, setRelationFilter] = useState('');
  const [conceptInput, setConceptInput] = useState('');
  const [concept, setConcept] = useState('');
  const [expanded, setExpanded] = useState(false);

  // Filter the graph a moment after typing stops, not on every key.
  useEffect(() => {
    const t = window.setTimeout(() => setConcept(conceptInput.trim()), DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [conceptInput]);

  const sources = useRequest(['kb', 'sources'], () => endpoints.kb.sources.list().then((r) => r.items));
  const graph = useRequest(
    ['kb', 'graph', { source: sourceFilter, relation: relationFilter, concept, expanded }],
    () => {
      const params: Record<string, string | number | undefined> = { limit: expanded ? EXPANDED_LIMIT : INITIAL_LIMIT };
      if (sourceFilter) params.source = sourceFilter;
      if (relationFilter) params.relation = relationFilter;
      if (concept) params.concept = concept;
      return endpoints.kb.graph.list(params);
    },
    { keepPreviousData: true },
  );
  const graphData = graph.data;

  usePageActions(
    <Button variant="secondary" leadingIcon={<RefreshCw size={16} aria-hidden="true" />} loading={graph.isFetching} onClick={graph.reload}>Refresh</Button>,
  );

  const handleNodeClick = useCallback(
    (node: { id: string }) => {
      if (node.id.startsWith('doc:')) navigate(`/knowledge-base?doc=${node.id.slice('doc:'.length)}`);
    },
    [navigate],
  );

  // Derived graph data, memoized so the canvas only re-renders on new data.
  const { fgNodes, filteredLinks } = useMemo(() => {
    if (!graphData) return { fgNodes: [], filteredLinks: [] };
    const nodes = (graphData.nodes ?? []).map((n) => ({
      id: n.id,
      label: n.label,
      kind: n.kind,
      doc_type: n.doc_type ?? null,
      status: n.status ?? null,
      degree: n.degree,
      color: KIND_COLORS[n.kind] ?? 'var(--ds-text-muted)',
    }));
    const links = (graphData.edges ?? []).map((e) => ({ source: e.source, target: e.target, relation: e.relation, weight: e.weight, provenance: e.provenance }));
    const nodeIdSet = new Set(nodes.map((n) => n.id));
    return { fgNodes: nodes, filteredLinks: links.filter((l) => nodeIdSet.has(l.source) && nodeIdSet.has(l.target)) };
  }, [graphData]);

  const relationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    (graphData?.edges ?? []).forEach((e) => counts.set(e.relation, (counts.get(e.relation) ?? 0) + 1));
    return counts;
  }, [graphData]);

  const activeFilters = (sourceFilter ? 1 : 0) + (relationFilter ? 1 : 0) + (concept ? 1 : 0);

  let body;
  if (graph.status === 'loading') {
    body = <div aria-busy="true"><Skeleton height="24rem" /></div>;
  } else if (graph.status === 'error' || !graphData) {
    body = <ErrorState title="Couldn't load the graph" message={graph.error?.userMessage} onRetry={graph.reload} retrying={graph.isFetching} />;
  } else if (fgNodes.length === 0) {
    body = (
      <EmptyState
        title="No graph data yet"
        description={activeFilters > 0 ? 'Nothing matches these filters. Clear them to see the whole graph.' : 'Ingest documents to build your knowledge graph.'}
        action={activeFilters === 0 ? <Button variant="primary" onClick={() => navigate('/knowledge-base')}>Go to the Library</Button> : undefined}
      />
    );
  } else {
    body = (
      <>
        <ErrorBoundary
          resetKey={`${graphData.total_nodes ?? 0}:${graphData.total_edges ?? 0}:${sourceFilter}:${relationFilter}:${concept}:${expanded}`}
          fallback={(_error, reset) => (
            <div className="sb-callout" role="alert">
              <strong>The knowledge graph failed to render.</strong>{' '}
              <Button size="sm" variant="secondary" onClick={() => { reset(); graph.reload(); }}>Retry</Button>
            </div>
          )}
        >
          <Suspense fallback={<Skeleton height="24rem" />}>
            <KnowledgeGraphCanvas nodes={fgNodes} edges={filteredLinks} onNodeClick={handleNodeClick} />
          </Suspense>
        </ErrorBoundary>

        <div className="sb-row">
          <span className="sb-meta" role="status">{graphData.total_nodes ?? 0} nodes · {graphData.total_edges ?? 0} edges{graphData.truncated && !expanded ? ' (showing the most connected)' : ''}</span>
          {graphData.truncated && !expanded && <Button size="sm" onClick={() => setExpanded(true)}>Load more</Button>}
        </div>

        {/* Text alternative to the canvas, which cannot be used from the keyboard. */}
        <section className="sb-stack-tight" aria-label="Graph nodes">
          <SectionHeader level={2} title={`All nodes (${fgNodes.length})`} description="Open a document from here, or from the graph." />
          <ul className="sb-node-list" aria-label="Graph nodes">
            {fgNodes.map((n) => (
              <li key={n.id}>
                {n.id.startsWith('doc:') ? (
                  <Button size="sm" variant="ghost" onClick={() => handleNodeClick(n)}>{n.label}</Button>
                ) : (
                  <span className="sb-secondary">{n.label} · {n.kind}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      </>
    );
  }

  return (
    <div className="sb-stack">
      <FilterBar
        label="Graph filters"
        activeCount={activeFilters}
        onClear={() => {
          setSourceFilter('');
          setRelationFilter('');
          setConceptInput('');
          setConcept('');
        }}
        search={<SearchInput aria-label="Search concepts and tags" placeholder="Search concepts / tags…" value={conceptInput} onValueChange={setConceptInput} />}
      >
        <Select aria-label="Filter by source" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
          <option value="">All sources</option>
          {(sources.data ?? []).map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
        </Select>
      </FilterBar>

      <div className="sb-chip-row" role="group" aria-label="Filter by relation">
        {RELATION_LABELS.map((rel) => {
          const count = relationCounts.get(rel) ?? 0;
          return (
            <Button key={rel} size="sm" variant={relationFilter === rel ? 'primary' : 'secondary'} aria-pressed={relationFilter === rel} onClick={() => setRelationFilter((prev) => (prev === rel ? '' : rel))}>
              {rel}{count > 0 ? ` (${count})` : ''}
            </Button>
          );
        })}
      </div>

      {body}
    </div>
  );
};
