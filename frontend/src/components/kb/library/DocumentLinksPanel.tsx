import { useRef, useState } from 'react';
import { Badge, Button, Field, IconButton, Input, SectionHeader, Tag } from '../../../design/ui';
import { X } from '../../../design/icons';
import type { KbBacklink, KbCitation, KbConnectSuggestion, KbLinksResponse } from '../../../services/api';
import type { KbLinkTarget } from '../../../hooks/kb/useKbDocumentDetail';
import '../secondBrain.css';

interface ConnectSuggestionsProps {
  items: KbConnectSuggestion[];
  busy: boolean;
  onConfirm: (documentId: number) => void;
}

export function ConnectSuggestions({ items, busy, onConfirm }: ConnectSuggestionsProps) {
  return (
    <section className="sb-stack-tight" aria-label="Connect this note">
      <SectionHeader level={3} title={`Connect this note (${items.length})`} />
      {items.length === 0 ? (
        <p className="sb-hint">No connect suggestions yet. Ingest related notes and they will appear here to link.</p>
      ) : (
        <ul className="sb-list sb-panel sb-panel-flush">
          {items.map((c) => (
            <li key={c.document_id} className="sb-item">
              <div className="sb-item-main">
                <strong>{c.title}</strong>
                <span className="sb-meta">{c.reasons.join(' · ')}</span>
                {c.shared_concepts.length > 0 && (
                  <span className="sb-badges">
                    {c.shared_concepts.slice(0, 3).map((sc) => <Badge key={sc} tone="success" icon={false}>{sc}</Badge>)}
                  </span>
                )}
              </div>
              <Button size="sm" variant="primary" disabled={busy} aria-label={`Link to ${c.title}`} onClick={() => onConfirm(c.document_id)}>Link</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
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
    <section className="sb-stack-tight" aria-label="Links and concepts">
      <SectionHeader level={3} title="Links & concepts" />

      <h4 className="ds-title-card">Concepts ({concepts.length})</h4>
      {concepts.length === 0 ? (
        <p className="sb-hint">No concepts linked to this note yet.</p>
      ) : (
        <div className="sb-chip-row">
          {concepts.map((c) =>
            c.edge_id != null ? (
              <Tag key={c.concept_id} onRemove={() => onDeleteEdge(c.edge_id as number)}>{`${c.name} · ${Math.round(c.weight * 100)}%`}</Tag>
            ) : (
              <Tag key={c.concept_id}>{`${c.name} · ${Math.round(c.weight * 100)}%`}</Tag>
            ),
          )}
        </div>
      )}

      <h4 className="ds-title-card">Linked notes ({related.length})</h4>
      {related.length === 0 ? (
        <p className="sb-hint">No linked notes yet. Add one below (automatic links can be removed too).</p>
      ) : (
        <ul className="sb-list">
          {related.map((r) => (
            <li key={`${r.id}-${r.relation}`} className="sb-edge">
              <span className="sb-grow">{r.title || `#${r.id}`}</span>
              <Badge tone="neutral" icon={false}>{r.relation}</Badge>
              {r.edge_id != null && (
                <IconButton size="sm" aria-label={`Remove link to ${r.title || `document ${r.id}`}`} onClick={() => onDeleteEdge(r.edge_id as number)}>
                  <X size={14} aria-hidden="true" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}

      <h4 className="ds-title-card">Linked from{linksStatus === 'ready' ? ` (${backlinksTotal})` : ''}</h4>
      {linksStatus === 'loading' ? (
        <p className="sb-hint" role="status">Loading backlinks…</p>
      ) : linksStatus === 'error' ? (
        <p className="sb-error-text" role="alert">
          Could not load links. <Button size="sm" variant="ghost" onClick={onRetryLinks}>Retry</Button>
        </p>
      ) : backlinks.length === 0 ? (
        <p className="sb-hint">No other notes link to this one.</p>
      ) : (
        <>
          <ul className="sb-list">
            {backlinks.map((b) => (
              <li key={b.id} className="sb-edge">
                <button type="button" className="sb-item-title sb-grow" title={b.path ?? undefined} onClick={() => onOpenDocument(b.id)}>{b.title || `#${b.id}`}</button>
                <Badge tone="neutral" icon={false}>{b.relation}</Badge>
              </li>
            ))}
          </ul>
          {backlinks.length < backlinksTotal && (
            <div><Button size="sm" loading={moreBusy} onClick={onLoadMoreBacklinks}>{moreBusy ? 'Loading…' : `Show more (${backlinksTotal - backlinks.length} left)`}</Button></div>
          )}
        </>
      )}

      <div className="sb-stack-tight">
        <div role="group" aria-label="Link target type" className="sb-row">
          <Button size="sm" variant={kind === 'concept' ? 'primary' : 'secondary'} aria-pressed={kind === 'concept'} onClick={() => switchKind('concept')}>Link to concept</Button>
          <Button size="sm" variant={kind === 'document' ? 'primary' : 'secondary'} aria-pressed={kind === 'document'} onClick={() => switchKind('document')}>Link to note</Button>
        </div>
        <Field label={kind === 'concept' ? 'Search concepts to link' : 'Search notes to link'} hideLabel>
          <Input
            placeholder={kind === 'concept' ? 'Type to search concepts…' : 'Type to search documents…'}
            value={query}
            onChange={(e) => { setQuery(e.target.value); void lookup(kind, e.target.value); }}
          />
        </Field>
        {results.length > 0 && (
          <ul className="sb-list sb-panel sb-panel-flush">
            {results.map((r) => (
              <li key={`${r.kind}-${r.id}`}>
                <button type="button" className="sb-note-item" disabled={busy} onClick={() => void create(r)}>{r.label}</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function CitationsPanel({ citations, onExport }: { citations: KbCitation[]; onExport: () => void }) {
  return (
    <section className="sb-stack-tight" aria-label="Citations">
      <SectionHeader level={3} title={`Citations (${citations.length})`} actions={<Button size="sm" onClick={onExport}>Export BibTeX</Button>} />
      {citations.length === 0 ? (
        <p className="sb-hint">No citations found. They are parsed from PDF reference lists and @cite syntax on ingest.</p>
      ) : (
        <ul className="sb-stack-tight">
          {citations.map((c) => (
            <li key={c.id} className="sb-chunk">
              <span><em>{c.title ?? c.raw_text ?? c.cite_key}</em>
                <span className="sb-secondary">
                  {c.authors?.length ? ` · ${c.authors.slice(0, 3).join(', ')}${c.authors.length > 3 ? ' et al.' : ''}` : ''}
                  {c.year ? ` (${c.year})` : ''}
                  {c.venue ? ` · ${c.venue}` : ''}
                </span>
              </span>
              <span className="sb-meta">[{c.cite_key}]{c.doi ? ` · doi:${c.doi}` : ''}{c.arxiv_id ? ` · arXiv:${c.arxiv_id}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
