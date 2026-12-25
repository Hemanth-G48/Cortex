import { useRef, useState } from 'react';
import type { KbBacklink, KbCitation, KbConnectSuggestion, KbLinksResponse } from '../../../services/api';
import type { KbLinkTarget } from '../../../hooks/kb/useKbDocumentDetail';

const empty = { fontSize: '0.72rem', color: 'var(--text-secondary)' } as const;
const subheading = { fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)', margin: '0.35rem 0 0.2rem' } as const;
const tinyButton = { padding: 0, minWidth: 0, fontSize: '0.62rem' } as const;

interface ConnectSuggestionsProps {
  items: KbConnectSuggestion[];
  busy: boolean;
  onConfirm: (documentId: number) => void;
}

export function ConnectSuggestions({ items, busy, onConfirm }: ConnectSuggestionsProps) {
  return (
    <>
      <h4 style={{ fontSize: '0.85rem', margin: '1rem 0 0.35rem' }}>🔌 Connect this note ({items.length})</h4>
      {items.length === 0 ? (
        <p style={empty}>No connect suggestions — ingest related notes and they'll appear here to link.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.5rem' }}>
          {items.map((c) => (
            <div
              key={c.document_id}
              className="card"
              style={{ padding: '0.55rem 0.8rem', display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}
            >
              <div style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontSize: '0.76rem', fontWeight: 600 }}>{c.title}</div>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-secondary)' }}>{c.reasons.join(' · ')}</div>
                {c.shared_concepts.length > 0 && (
                  <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                    {c.shared_concepts.slice(0, 3).map((sc) => (
                      <span
                        key={sc}
                        style={{ fontSize: '0.62rem', background: '#10b98122', color: '#047857', padding: '0.05rem 0.4rem', borderRadius: 999 }}
                      >
                        {sc}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                aria-label={`Link to ${c.title}`}
                onClick={() => onConfirm(c.document_id)}
              >
                Link
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

interface LinksPanelProps {
  links: KbLinksResponse | null;
  busy: boolean;
  onSearch: (kind: KbLinkTarget['kind'], q: string) => Promise<KbLinkTarget[]>;
  onCreate: (target: KbLinkTarget) => Promise<boolean>;
  onDeleteEdge: (edgeId: number) => void;
  onOpenDocument: (documentId: number) => void;
  /** Request state of the links fetch; a failure is not an empty list. */
  linksStatus: 'loading' | 'ready' | 'error';
  onRetryLinks: () => void;
  /** Backlinks beyond the first page, already fetched. */
  moreBacklinks: KbBacklink[];
  moreBusy: boolean;
  onLoadMoreBacklinks: () => void;
}

/** Concepts and notes linked to the open note, with a picker to add more. */
export function LinksPanel({ links, busy, onSearch, onCreate, onDeleteEdge, onOpenDocument, linksStatus, onRetryLinks, moreBacklinks, moreBusy, onLoadMoreBacklinks }: LinksPanelProps) {
  const [kind, setKind] = useState<KbLinkTarget['kind']>('concept');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<KbLinkTarget[]>([]);
  // Only the newest lookup may fill the list.
  const seq = useRef(0);

  const concepts = links?.concepts ?? [];
  const related = links?.related ?? [];
  const backlinks = [...(links?.backlinks ?? []), ...moreBacklinks];
  const backlinksTotal = links?.backlinks_total ?? backlinks.length;

  const lookup = async (nextKind: KbLinkTarget['kind'], q: string) => {
    const mine = ++seq.current;
    const found = await onSearch(nextKind, q);
    if (seq.current === mine) setResults(found);
  };

  const switchKind = (next: KbLinkTarget['kind']) => {
    setKind(next);
    setResults([]);
    if (query.trim()) void lookup(next, query);
  };

  const create = async (target: KbLinkTarget) => {
    if (await onCreate(target)) {
      seq.current += 1;
      setQuery('');
      setResults([]);
    }
  };

  return (
    <>
      <h4 style={{ fontSize: '0.85rem', margin: '1rem 0 0.35rem' }}>🔗 Links & concepts</h4>

      <div style={subheading}>CONCEPTS ({concepts.length})</div>
      {concepts.length === 0 ? (
        <p style={empty}>No concepts linked to this note yet.</p>
      ) : (
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
          {concepts.map((c) => (
            <span
              key={c.concept_id}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.72rem',
                background: '#10b98122',
                color: '#047857',
                padding: '0.15rem 0.55rem',
                borderRadius: 999,
              }}
            >
              {c.name}
              <span style={{ opacity: 0.6, fontWeight: 400 }}>· {Math.round(c.weight * 100)}%</span>
              {c.edge_id != null && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={tinyButton}
                  title="Remove link"
                  aria-label={`Remove link to concept ${c.name}`}
                  onClick={() => onDeleteEdge(c.edge_id as number)}
                >
                  ✕
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <div style={subheading}>LINKED NOTES ({related.length})</div>
      {related.length === 0 ? (
        <p style={empty}>No linked notes yet — add one below (auto edges can be removed too).</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginBottom: '0.5rem' }}>
          {related.map((r) => (
            <div
              key={`${r.id}-${r.relation}`}
              style={{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'center' }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {r.title || `#${r.id}`}
              </span>
              <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{r.relation}</span>
              {r.edge_id != null && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={tinyButton}
                  title="Remove link"
                  aria-label={`Remove link to ${r.title || `document ${r.id}`}`}
                  onClick={() => onDeleteEdge(r.edge_id as number)}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={subheading}>LINKED FROM{linksStatus === 'ready' ? ` (${backlinksTotal})` : ''}</div>
      {linksStatus === 'loading' ? (
        <p style={empty} role="status">Loading backlinks…</p>
      ) : linksStatus === 'error' ? (
        <p style={empty} role="alert">
          Could not load links.{' '}
          <button type="button" className="btn btn-sm btn-ghost" style={tinyButton} onClick={onRetryLinks}>
            Retry
          </button>
        </p>
      ) : backlinks.length === 0 ? (
        <p style={empty}>No other notes link to this one.</p>
      ) : (
        <>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            {backlinks.map((b) => (
              <li key={b.id} style={{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ ...tinyButton, border: 'none', fontSize: '0.72rem', textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}
                  title={b.path ?? undefined}
                  onClick={() => onOpenDocument(b.id)}
                >
                  {b.title || `#${b.id}`}
                </button>
                <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{b.relation}</span>
              </li>
            ))}
          </ul>
          {backlinks.length < backlinksTotal && (
            <button type="button" className="btn btn-sm btn-ghost" disabled={moreBusy} onClick={onLoadMoreBacklinks}>
              {moreBusy ? 'Loading…' : `Show more (${backlinksTotal - backlinks.length} left)`}
            </button>
          )}
        </>
      )}

      <div style={{ marginTop: '0.5rem' }}>
        <div role="group" aria-label="Link target type" style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.35rem' }}>
          <button
            type="button"
            className={`btn btn-sm ${kind === 'concept' ? 'btn-primary' : 'btn-ghost'}`}
            aria-pressed={kind === 'concept'}
            onClick={() => switchKind('concept')}
          >
            💡 Link to concept
          </button>
          <button
            type="button"
            className={`btn btn-sm ${kind === 'document' ? 'btn-primary' : 'btn-ghost'}`}
            aria-pressed={kind === 'document'}
            onClick={() => switchKind('document')}
          >
            📄 Link to note
          </button>
        </div>
        <input
          className="form-input"
          style={{ width: '100%', fontSize: '0.75rem' }}
          placeholder={kind === 'concept' ? 'Type to search concepts…' : 'Type to search documents…'}
          aria-label={kind === 'concept' ? 'Search concepts to link' : 'Search notes to link'}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            void lookup(kind, e.target.value);
          }}
        />
        {results.length > 0 && (
          <div style={{ marginTop: '0.3rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {results.map((r) => (
              <button
                key={`${r.kind}-${r.id}`}
                type="button"
                disabled={busy}
                className="btn btn-sm btn-ghost"
                style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                onClick={() => void create(r)}
              >
                {r.kind === 'concept' ? '💡' : '📄'} {r.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export function CitationsPanel({ citations, onExport }: { citations: KbCitation[]; onExport: () => void }) {
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: '1.1rem 0 0.35rem' }}>
        <h4 style={{ fontSize: '0.85rem', margin: 0 }}>📚 Citations ({citations.length})</h4>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onExport}>
          Export BibTeX
        </button>
      </div>
      {citations.length === 0 ? (
        <p style={empty}>No citations found — they're parsed from PDF reference lists and @cite syntax on ingest.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.5rem' }}>
          {citations.map((c) => (
            <div key={c.id} style={{ fontSize: '0.74rem', borderLeft: '3px solid var(--accent, #2563eb)', paddingLeft: '0.6rem' }}>
              <span style={{ fontStyle: 'italic' }}>{c.title ?? c.raw_text ?? c.cite_key}</span>
              <span style={{ color: 'var(--text-secondary)' }}>
                {c.authors?.length ? ` — ${c.authors.slice(0, 3).join(', ')}${c.authors.length > 3 ? ' et al.' : ''}` : ''}
                {c.year ? ` (${c.year})` : ''}
                {c.venue ? ` · ${c.venue}` : ''}
              </span>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
                [{c.cite_key}]
                {c.doi ? ` · doi:${c.doi}` : ''}
                {c.arxiv_id ? ` · arXiv:${c.arxiv_id}` : ''}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
