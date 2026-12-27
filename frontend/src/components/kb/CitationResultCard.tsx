import { useMemo, useState } from 'react';
import { Badge, Button } from '../../design/ui';
import type { KbSearchItem } from '../../services/api';
import { stripFrontMatter, stripHeadingMarker } from '../../utils/frontMatter';
import './secondBrain.css';

const MARK_RE = /<mark>|<\/mark>/g;

interface Props {
  item: KbSearchItem;
  /** Original user query. Kept for callers that track click-through; the card itself shows no copy of it. */
  query: string;
  /** Optional: fired when the card body is opened (click-through tracking). */
  onOpen?: (item: KbSearchItem) => void;
  onFeedback?: (item: KbSearchItem, rating: -1 | 0 | 1) => void;
}

/**
 * Render an FTS snippet, turning the backend's `<mark>`/`</mark>` marker tokens
 * into real <mark> elements. Every segment is rendered as a React text child
 * (auto-escaped) — no dangerouslySetInnerHTML, so snippets can't inject HTML.
 */
function HighlightedSnippet({ snippet }: { snippet: string }) {
  const parts = useMemo(() => {
    const out: { text: string; hit: boolean }[] = [];
    let hit = false;
    let last = 0;
    for (const m of snippet.matchAll(MARK_RE)) {
      const before = snippet.slice(last, m.index);
      if (before) out.push({ text: before, hit });
      hit = m[0] === '<mark>';
      last = (m.index ?? 0) + m[0].length;
    }
    const tail = snippet.slice(last);
    if (tail) out.push({ text: tail, hit });
    return out;
  }, [snippet]);

  if (parts.length === 0) return <>{snippet || '—'}</>;
  return (
    <>
      {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

export const CitationResultCard = ({ item, onOpen, onFeedback }: Props) => {
  const [rating, setRating] = useState<-1 | 0 | 1>(0);
  // The page comes from the stored PDF boundaries; no page is shown when none are stored (W3-7).
  const page = item.page ?? null;
  const path = item.source_path || item.title || `doc ${item.document_id}`;
  const sources = item.sources?.length ? item.sources : [];
  const snippetBody = stripHeadingMarker(stripFrontMatter(item.snippet));

  const rate = (next: -1 | 1) => {
    // Pressing the active rating again withdraws it.
    const value = rating === next ? 0 : next;
    setRating(value);
    onFeedback?.(item, value);
  };

  return (
    <article className="sb-panel sb-result">
      <div className="sb-result-head">
        <button type="button" className="sb-result-title sb-item-title" title="Open document" onClick={() => onOpen?.(item)}>
          {item.title || path}
        </button>
        <div className="sb-badges">
          <Badge tone="primary" icon={false}>{item.doc_type}</Badge>
          {sources.map((s) => <Badge key={s} tone="success" icon={false}>{s}</Badge>)}
          <span className="sb-meta sb-num" title={item.reranked ? 'Fusion score. Results are ordered by the reranker, so this is not the final relevance.' : undefined}>
            {Math.round(item.score * 100) / 100}
            {item.reranked ? ' fused' : ''}
          </span>
        </div>
      </div>

      {/* Citation line: source path · heading · page */}
      <div className="sb-meta sb-cite">
        <span className="sb-cite-path" title={path}>{path}</span>
        {item.heading_path && <span>· {item.heading_path}</span>}
        {page !== null && <span>· p.{page}</span>}
        {item.doc_date && <span>· {item.doc_date}</span>}
      </div>

      {/* A snippet that is only front matter has no text to show, so no line is drawn (F-04, F-22). */}
      {snippetBody !== '' && (
        <p className="sb-snippet">
          <HighlightedSnippet snippet={snippetBody} />
        </p>
      )}

      <div className="sb-row">
        <Button size="sm" variant="ghost" onClick={() => onOpen?.(item)}>Open in vault</Button>
        {onFeedback && (
          <div className="sb-right sb-row" role="group" aria-label="Rate this result">
            <Button size="sm" variant="ghost" aria-label="Helpful result" aria-pressed={rating === 1} onClick={() => rate(1)}>Helpful</Button>
            <Button size="sm" variant="ghost" aria-label="Not helpful result" aria-pressed={rating === -1} onClick={() => rate(-1)}>Not helpful</Button>
          </div>
        )}
      </div>
    </article>
  );
};
