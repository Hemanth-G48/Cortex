import { useEffect, useState } from 'react';
import { Badge, Button, FilterBar, IconButton, Pagination, SearchInput, SectionHeader, Select, Table, type Column } from '../../../design/ui';
import { RefreshCw, Trash2 } from '../../../design/icons';
import { PageState } from '../../../app/PageState';
import type { UseRequestResult } from '../../../data/useRequest';
import type { KbDocument, KbSource } from '../../../services/api';
import { DOCUMENT_STATUSES } from '../../../hooks/kb/useKbFilters';
import { LIBRARY_PAGE_SIZE, type KbLibraryRow } from '../../../hooks/kb/useKbLibrary';
import { STATUS_TONE } from './format';
import '../secondBrain.css';

interface RowActions {
  onOpen: (doc: KbDocument) => void;
  onOpenById: (id: number) => void;
  onReindex: (id: number) => void;
  onRemove: (id: number, name: string) => void;
}

type DocRow = Extract<KbLibraryRow, { kind: 'document' }>;
type HitRow = Extract<KbLibraryRow, { kind: 'hit' }>;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const docName = (d: KbDocument) => d.title ?? d.path_rel ?? `Document #${d.id}`;

function columns(actions: RowActions): Column<DocRow>[] {
  return [
    {
      id: 'title',
      header: 'Document',
      cell: ({ doc: d }) => (
        <div className="sb-item-main">
          <button type="button" className="sb-item-title" onClick={() => actions.onOpen(d)}>{docName(d)}</button>
          {d.path_rel && <span className="sb-meta">{d.path_rel}</span>}
          {d.source_url && (
            <a className="sb-meta sb-link" href={d.source_url} target="_blank" rel="noopener noreferrer">{d.source_url}</a>
          )}
          {d.status === 'failed' && (
            <span className="sb-error-text">Couldn’t index: {d.last_error ?? 'no reason recorded. Reindex to retry.'}</span>
          )}
          {d.metadata?.wikilinks?.length ? (
            <span className="sb-meta">Links: {d.metadata.wikilinks.slice(0, 4).join(', ')}{d.metadata.wikilinks.length > 4 ? '…' : ''}</span>
          ) : null}
        </div>
      ),
    },
    { id: 'type', header: 'Type', width: '5rem', cell: ({ doc: d }) => <span className="sb-secondary">{d.doc_type.toUpperCase()}</span> },
    {
      id: 'status',
      header: 'Status',
      width: '11rem',
      cell: ({ doc: d }) => (
        <span className="sb-badges">
          <Badge tone={STATUS_TONE[d.status] ?? 'neutral'}>{cap(d.status)}</Badge>
          {d.ocr_used && <Badge tone="neutral" icon={false}>OCR</Badge>}
          {d.needs_ocr && !d.ocr_used && <Badge tone="warning">Needs OCR</Badge>}
        </span>
      ),
    },
    { id: 'size', header: 'Size', numeric: true, width: '10rem', cell: ({ doc: d }) => `${d.char_count.toLocaleString()} chars · ${d.chunk_count} chunks` },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '6rem',
      cell: ({ doc: d }) => (
        <span className="sb-item-actions">
          <IconButton aria-label={`Reindex ${docName(d)}`} size="sm" onClick={() => actions.onReindex(d.id)}>
            <RefreshCw size={14} aria-hidden="true" />
          </IconButton>
          <IconButton aria-label={`Delete ${docName(d)}`} size="sm" onClick={() => actions.onRemove(d.id, docName(d))}>
            <Trash2 size={14} aria-hidden="true" />
          </IconButton>
        </span>
      ),
    },
  ];
}

function Hit({ row, onOpenById }: { row: HitRow; onOpenById: (id: number) => void }) {
  return (
    <li className="sb-item">
      <div className="sb-item-main">
        <button type="button" className="sb-item-title" onClick={() => onOpenById(row.id)}>{row.title}</button>
        <span className="sb-meta">{row.docType.toUpperCase()}{row.path ? ` · ${row.path}` : ''}</span>
        {row.sourceUrl && <span className="sb-meta">{row.sourceUrl}</span>}
        {row.snippet && <span className="sb-snippet">{row.snippet.slice(0, 220)}{row.snippet.length > 220 ? '…' : ''}</span>}
      </div>
      <Badge tone="info" icon={false}>Match</Badge>
    </li>
  );
}

interface DocumentsSectionProps extends RowActions {
  docs: UseRequestResult<{ rows: KbLibraryRow[]; total: number }>;
  page: number;
  onPageChange: (page: number) => void;
  sources: KbSource[];
  source: string;
  status: string;
  query: string;
  onSourceChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onQueryChange: (value: string) => void;
  onClearFilters: () => void;
}

export function DocumentsSection({
  docs, page, onPageChange, sources, source, status, query,
  onSourceChange, onStatusChange, onQueryChange, onClearFilters, ...actions
}: DocumentsSectionProps) {
  // What is typed; `query` is what was last submitted (each search is recorded in the search history).
  const [draft, setDraft] = useState(query);
  useEffect(() => setDraft(query), [query]);

  const searching = query !== '';
  const activeCount = (source ? 1 : 0) + (status ? 1 : 0) + (query ? 1 : 0);

  // Leaving a page past the last one (after deletes) lands on the last page instead of an empty table.
  const total = docs.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / LIBRARY_PAGE_SIZE));
  useEffect(() => {
    if (!searching && docs.data && page > pageCount) onPageChange(pageCount);
  }, [searching, docs.data, page, pageCount, onPageChange]);

  const empty = searching
    ? { title: 'No matches', description: `Nothing in your Second Brain matches “${query}”.`, action: <Button onClick={() => onQueryChange('')}>Show all documents</Button> }
    : activeCount > 0
      ? { title: 'No documents match these filters', description: 'Try another source or status.', action: <Button onClick={onClearFilters}>Clear filters</Button> }
      : { title: 'No documents yet', description: 'Scan a source or upload a file to populate your Second Brain.' };

  return (
    <section className="sb-section" aria-label="Documents">
      <SectionHeader level={2} title="Documents" description="Everything ingested from your sources, uploads and clips." />
      <FilterBar
        label="Document filters"
        activeCount={activeCount}
        onClear={onClearFilters}
        search={
          <form className="sb-row" onSubmit={(e) => { e.preventDefault(); onQueryChange(draft); }}>
            <SearchInput
              className="sb-grow"
              aria-label="Search documents"
              placeholder="Search your notes…"
              value={draft}
              onValueChange={(v) => { setDraft(v); if (v === '' && query) onQueryChange(''); }}
            />
            <Button type="submit">Search</Button>
          </form>
        }
      >
        <Select aria-label="Filter by source" value={source} onChange={(e) => onSourceChange(e.target.value)}>
          <option value="">All sources</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Select
          aria-label="Filter by status"
          value={status}
          // Search results are not filtered by index status.
          disabled={searching}
          title={searching ? 'Clear the search to filter by status' : undefined}
          onChange={(e) => onStatusChange(e.target.value)}
        >
          <option value="">Any status</option>
          {DOCUMENT_STATUSES.map((st) => <option key={st} value={st}>{cap(st)}</option>)}
        </Select>
      </FilterBar>

      <PageState
        request={docs}
        what="documents"
        isEmpty={(d) => d.rows.length === 0}
        empty={empty}
        skeleton={<Table caption="Loading documents…" columns={columns(actions)} rows={[]} rowKey={(r) => r.id} loading loadingRows={5} />}
      >
        {({ rows, total: n }) => {
          const from = (page - 1) * LIBRARY_PAGE_SIZE + 1;
          if (searching) {
            return (
              <div className="sb-stack-tight">
                <p className="sb-docs-count" role="status">{rows.length} document{rows.length === 1 ? '' : 's'} match “{query}”</p>
                <ul className="sb-list sb-panel sb-panel-flush">
                  {rows.map((row) => row.kind === 'hit' && <Hit key={row.id} row={row} onOpenById={actions.onOpenById} />)}
                </ul>
              </div>
            );
          }
          return (
            <div className="sb-stack-tight">
              <Table
                className="sb-docs-table"
                caption="Documents"
                columns={columns(actions)}
                rows={rows.filter((r): r is DocRow => r.kind === 'document')}
                rowKey={(r) => r.id}
              />
              <Pagination
                page={page}
                pageCount={Math.max(1, Math.ceil(n / LIBRARY_PAGE_SIZE))}
                onPageChange={onPageChange}
                summary={`Showing ${from.toLocaleString()}–${Math.min(n, from + rows.length - 1).toLocaleString()} of ${n.toLocaleString()} documents`}
              />
            </div>
          );
        }}
      </PageState>
    </section>
  );
}
