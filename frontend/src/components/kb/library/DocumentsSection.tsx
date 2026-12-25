import { useEffect, useState } from 'react';
import { EmptyState } from '../../shared/EmptyState';
import type { KbDocument, KbSource } from '../../../services/api';
import { DOCUMENT_STATUSES } from '../../../hooks/kb/useKbFilters';
import type { KbLibraryRow } from '../../../hooks/kb/useKbLibrary';
import { STATUS_COLORS, mutedText } from './format';
import { Chip, InlineError } from './primitives';

const rowStyle = {
  padding: '0.75rem 1rem',
  display: 'flex',
  alignItems: 'center',
  gap: '0.75rem',
  flexWrap: 'wrap',
  cursor: 'pointer',
} as const;

// The title is the row's keyboard target; it looks like text, not a button.
const titleButton = {
  background: 'none',
  border: 'none',
  padding: 0,
  font: 'inherit',
  fontSize: '0.9rem',
  fontWeight: 700,
  color: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
} as const;

interface RowActions {
  onOpen: (doc: KbDocument) => void;
  onOpenById: (id: number) => void;
  onReindex: (id: number) => void;
  onRemove: (id: number) => void;
}

function DocumentRow({ doc: d, actions }: { doc: KbDocument; actions: RowActions }) {
  const name = d.title ?? d.path_rel ?? `Document #${d.id}`;
  return (
    <li className="card" style={rowStyle} onClick={() => actions.onOpen(d)}>
      <div style={{ flex: 1, minWidth: 180 }}>
        <button type="button" style={titleButton}>
          {name}
        </button>
        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
          {d.doc_type.toUpperCase()} · {d.char_count.toLocaleString()} chars · {d.chunk_count} chunks
          {d.path_rel ? ` · ${d.path_rel}` : ''}
        </div>
        {d.source_url && (
          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
            🔗{' '}
            <a
              href={d.source_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              {d.source_url}
            </a>
          </div>
        )}
        {d.status === 'failed' && (
          <div style={{ fontSize: '0.72rem', color: '#f87171' }}>
            Couldn’t index: {d.last_error ?? 'no reason recorded — press ⟳ to retry'}
          </div>
        )}
        {d.metadata?.wikilinks?.length ? (
          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
            🔗 {d.metadata.wikilinks.slice(0, 4).join(', ')}
            {d.metadata.wikilinks.length > 4 ? '…' : ''}
          </div>
        ) : null}
      </div>
      <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <Chip label={d.status} color={STATUS_COLORS[d.status] ?? '#6b7280'} />
        {d.ocr_used && <Chip label="OCR" color="#8b5cf6" />}
        {d.needs_ocr && !d.ocr_used && <Chip label="needs OCR" color="#f59e0b" />}
      </div>
      <div style={{ display: 'flex', gap: '0.35rem' }}>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          title="Reindex"
          aria-label={`Reindex ${name}`}
          onClick={(e) => {
            e.stopPropagation();
            actions.onReindex(d.id);
          }}
        >
          ⟳
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          title="Delete"
          aria-label={`Delete ${name}`}
          onClick={(e) => {
            e.stopPropagation();
            actions.onRemove(d.id);
          }}
        >
          🗑
        </button>
      </div>
    </li>
  );
}

function HitRow({ row, onOpenById }: { row: Extract<KbLibraryRow, { kind: 'hit' }>; onOpenById: (id: number) => void }) {
  return (
    <li className="card" style={rowStyle} onClick={() => onOpenById(row.id)}>
      <div style={{ flex: 1, minWidth: 180 }}>
        <button type="button" style={titleButton}>
          {row.title}
        </button>
        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
          {row.docType.toUpperCase()}
          {row.path ? ` · ${row.path}` : ''}
        </div>
        {row.sourceUrl && (
          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
            🔗 {row.sourceUrl}
          </div>
        )}
        {row.snippet && (
          <div style={{ fontSize: '0.75rem', opacity: 0.85, marginTop: '0.15rem' }}>
            {row.snippet.slice(0, 220)}
            {row.snippet.length > 220 ? '…' : ''}
          </div>
        )}
      </div>
      <Chip label="match" color="#3b82f6" />
    </li>
  );
}

interface DocumentsSectionProps extends RowActions {
  rows: KbLibraryRow[];
  /** Number of documents matching the filters, which can exceed `rows`. */
  total: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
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
  rows,
  total,
  loading,
  error,
  onRetry,
  sources,
  source,
  status,
  query,
  onSourceChange,
  onStatusChange,
  onQueryChange,
  onClearFilters,
  ...actions
}: DocumentsSectionProps) {
  // What is typed; `query` is what was last submitted.
  const [draft, setDraft] = useState(query);
  useEffect(() => {
    setDraft(query);
  }, [query]);

  const searching = query !== '';
  const filtered = source !== '' || status !== '';

  let empty: React.ReactNode = null;
  if (searching) {
    empty = (
      <EmptyState
        icon="🔍"
        title="No matches"
        message={`Nothing in your knowledge base matches “${query}”.`}
        vaultAware={false}
        action={
          <button type="button" className="btn btn-ghost" onClick={() => onQueryChange('')}>
            Clear search
          </button>
        }
      />
    );
  } else if (filtered) {
    empty = (
      <EmptyState
        icon="📄"
        title="No documents match these filters"
        message="Try another source or status."
        vaultAware={false}
        action={
          <button type="button" className="btn btn-ghost" onClick={onClearFilters}>
            Clear filters
          </button>
        }
      />
    );
  } else {
    empty = (
      <EmptyState
        icon="📄"
        title="No documents"
        message="Scan a source or upload a file to populate your knowledge base."
      />
    );
  }

  return (
    <section aria-labelledby="kb-documents-heading">
      <h3 id="kb-documents-heading" style={{ margin: '1.25rem 0 0.5rem', fontSize: '0.95rem' }}>
        📄 Documents
      </h3>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        <select
          className="form-input"
          style={{ maxWidth: 200 }}
          aria-label="Filter by source"
          value={source}
          onChange={(e) => onSourceChange(e.target.value)}
        >
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          className="form-input"
          style={{ maxWidth: 160 }}
          aria-label="Filter by status"
          value={status}
          // Search results are not filtered by index status.
          disabled={searching}
          title={searching ? 'Clear the search to filter by status' : undefined}
          onChange={(e) => onStatusChange(e.target.value)}
        >
          <option value="">Any status</option>
          {DOCUMENT_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
        <form
          role="search"
          style={{ display: 'flex', gap: '0.4rem', flex: 1, minWidth: 220 }}
          onSubmit={(e) => {
            e.preventDefault();
            onQueryChange(draft);
          }}
        >
          <input
            className="form-input"
            type="search"
            style={{ minWidth: 160, flex: 1 }}
            placeholder="Search your notes…"
            aria-label="Search documents"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-ghost">
            Search
          </button>
          {searching && (
            <button type="button" className="btn btn-ghost" onClick={() => onQueryChange('')}>
              Clear
            </button>
          )}
        </form>
      </div>

      {error ? (
        <InlineError message={`Could not load documents: ${error}`} onRetry={onRetry} />
      ) : loading ? (
        // Also shown while a filter or search change loads, so rows from the
        // previous view are never shown under the new one's label.
        <p role="status" style={mutedText}>
          Loading documents…
        </p>
      ) : rows.length === 0 ? (
        empty
      ) : (
        <>
          <p role="status" style={{ ...mutedText, fontSize: '0.72rem', margin: '0 0 0.4rem' }}>
            {searching
              ? `${rows.length} document${rows.length === 1 ? '' : 's'} match “${query}”`
              : total > rows.length
                ? `Showing ${rows.length} of ${total.toLocaleString()} documents — filter or search to narrow down`
                : `${rows.length} document${rows.length === 1 ? '' : 's'}`}
          </p>
          <ul style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', listStyle: 'none', margin: 0, padding: 0 }}>
            {rows.map((row) =>
              row.kind === 'document' ? (
                <DocumentRow key={row.id} doc={row.doc} actions={actions} />
              ) : (
                <HitRow key={row.id} row={row} onOpenById={actions.onOpenById} />
              ),
            )}
          </ul>
        </>
      )}
    </section>
  );
}
