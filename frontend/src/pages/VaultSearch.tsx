import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Field, FilterBar, Input, Pagination, SearchInput, Select, Skeleton } from '../design/ui';
import { CitationResultCard } from '../components/kb/CitationResultCard';
import { useRequest } from '../data/useRequest';
import { useFlash } from '../hooks/kb/useNotice';
import { endpoints, type KbSearchItem, type KbSearchMode } from '../services/api';
import '../components/kb/secondBrain.css';

const MODES: { value: KbSearchMode; label: string }[] = [
  { value: 'keyword', label: 'Keyword' },
  { value: 'semantic', label: 'Semantic' },
  { value: 'hybrid', label: 'Hybrid' },
];

const PAGE_SIZE = 10;
const DEBOUNCE_MS = 300;

/** Keys this page owns in the URL; every other param (the hub's `tab`) is left alone. */
const OWN_PARAMS = ['q', 'mode', 'page', 'folder', 'type'];

/** Search over the indexed documents (the Library). Query, mode, page and filters live in the URL so results can be shared. */
export const VaultSearch = () => {
  const navigate = useNavigate();
  const flash = useFlash();
  const [params, setParams] = useSearchParams();

  const [query, setQuery] = useState(params.get('q') ?? '');
  const [mode, setMode] = useState<KbSearchMode>((params.get('mode') as KbSearchMode | null) ?? 'hybrid');
  const [page, setPage] = useState(Math.max(1, Number(params.get('page')) || 1));
  const [folder, setFolder] = useState(params.get('folder') ?? '');
  const [docType, setDocType] = useState(params.get('type') ?? '');
  // The query a request is made for: follows `query` after a pause, or at once on submit.
  const [committed, setCommitted] = useState(query);

  // Keep the URL in sync so results stay deep-linkable.
  useEffect(() => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        OWN_PARAMS.forEach((k) => next.delete(k));
        if (query.trim()) next.set('q', query.trim());
        next.set('mode', mode);
        if (page > 1) next.set('page', String(page));
        if (folder.trim()) next.set('folder', folder.trim());
        if (docType) next.set('type', docType);
        return next;
      },
      { replace: true },
    );
  }, [query, mode, page, folder, docType, setParams]);

  // Debounced auto-search so typing doesn't hammer the API; Enter searches immediately.
  useEffect(() => {
    if (!query.trim()) {
      setCommitted('');
      return;
    }
    const t = window.setTimeout(() => setCommitted(query), DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  const q = committed.trim();
  const search = useRequest(
    ['kb', 'search', { q, mode, page, folder: folder.trim(), docType }],
    () =>
      endpoints.kb.search.run(q, {
        mode,
        page,
        page_size: PAGE_SIZE,
        ...(folder.trim() ? { folder: folder.trim() } : {}),
        ...(docType ? { doc_type: docType } : {}),
      }),
    { enabled: q !== '', keepPreviousData: true },
  );

  const items = search.data?.items ?? [];
  const total = search.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const expanded = search.data && search.data.expanded_query !== search.data.original_query ? search.data.expanded_query : '';
  const activeFilters = (folder.trim() ? 1 : 0) + (docType ? 1 : 0);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setCommitted(query);
  };

  const openItem = (item: KbSearchItem) => {
    // Click-through tracking (Idea 25 phrase 48 / Idea 29): best effort.
    void endpoints.kb.search.feedback({ query, mode, chunk_id: item.chunk_id, clicked: true }).catch(() => {});
    navigate(`/knowledge-base?doc=${item.document_id}`);
  };

  const rateItem = (item: KbSearchItem, rating: -1 | 0 | 1) => {
    endpoints.kb.search.feedback({ query, mode, chunk_id: item.chunk_id, rating }).catch(() => flash('Could not record your rating', 'error'));
  };

  const changeFilter = (set: (v: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };

  let results;
  if (q === '') {
    results = <EmptyState title="Search your vault" description="Type a query and pick a mode. Hybrid combines keyword and semantic retrieval." />;
  } else if (search.status === 'loading') {
    results = (
      <div aria-busy="true" className="sb-results">
        <Skeleton height="5rem" /><Skeleton height="5rem" /><Skeleton height="5rem" />
      </div>
    );
  } else if (search.status === 'error' || !search.data) {
    results = <ErrorState title="Search failed" message={search.error?.userMessage} onRetry={search.reload} retrying={search.isFetching} />;
  } else if (items.length === 0) {
    results = <EmptyState title="No matches" description={`Nothing matched “${q}”. Try fewer words or switch modes.`} />;
  } else {
    results = (
      <>
        <div className="sb-results" aria-busy={search.isFetching}>
          {items.map((item) => (
            <CitationResultCard key={`${item.chunk_id}-${item.document_id}`} item={item} query={query} onOpen={openItem} onFeedback={rateItem} />
          ))}
        </div>
        {total > PAGE_SIZE && (
          <Pagination
            page={page}
            pageCount={pageCount}
            onPageChange={setPage}
            summary={`Showing ${(page - 1) * PAGE_SIZE + 1}–${Math.min(total, page * PAGE_SIZE)} of ${total} results`}
          />
        )}
      </>
    );
  }

  return (
    <div className="sb-stack">
      <FilterBar
        label="Search filters"
        activeCount={activeFilters}
        onClear={() => {
          setFolder('');
          setDocType('');
          setPage(1);
        }}
        search={
          <form className="sb-search-box" onSubmit={submit}>
            <SearchInput className="sb-grow" aria-label="Search query" placeholder="Search your notes…" value={query} onValueChange={setQuery} />
            <Button type="submit" variant="primary" loading={search.isFetching && q !== ''} disabled={!query.trim()}>
              {search.isFetching && q !== '' ? 'Searching…' : 'Search'}
            </Button>
          </form>
        }
      >
        <Field label="Folder" hideLabel>
          <Input placeholder="All folders" aria-label="Folder" value={folder} onChange={(e) => changeFilter(setFolder)(e.target.value)} />
        </Field>
        <Field label="Type" hideLabel>
          <Select aria-label="Type" value={docType} onChange={(e) => changeFilter(setDocType)(e.target.value)}>
            <option value="">All types</option>
            <option value="md">Markdown</option>
            <option value="pdf">PDF</option>
            <option value="docx">Word</option>
            <option value="txt">Text</option>
          </Select>
        </Field>
      </FilterBar>

      <p className="sb-hint">Natural-language questions work in Hybrid mode; Keyword matches exact words.</p>

      <div className="sb-row">
        <div className="sb-modes" role="group" aria-label="Search mode">
          {MODES.map((m) => (
            <Button key={m.value} size="sm" variant={mode === m.value ? 'primary' : 'ghost'} aria-pressed={mode === m.value} onClick={() => { setMode(m.value); setPage(1); }}>
              {m.label}
            </Button>
          ))}
        </div>
        {total > 0 && (
          <span className="sb-right sb-meta" role="status" aria-live="polite">
            {total} result{total === 1 ? '' : 's'} · page {page}/{pageCount}
          </span>
        )}
      </div>

      {/* Phrase 40: what the query was expanded to. */}
      {expanded && <div className="sb-expanded">Query expanded: <code>{expanded}</code></div>}

      {results}
    </div>
  );
};
