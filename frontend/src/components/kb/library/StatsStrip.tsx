import { Badge } from '../../../design/ui';
import type { KbStats } from '../../../services/api';
import '../secondBrain.css';

/** One-line totals for the Second Brain. */
export function StatsStrip({ stats }: { stats: KbStats }) {
  const items: [string, number][] = [
    ['documents', stats.document_count],
    ['chunks', stats.chunk_count],
    ['embedded', stats.embedding_count],
    ['tags', stats.tag_count],
    ['concepts', stats.concept_count],
    ['links', stats.edge_count],
    ['duplicates', stats.duplicate_count],
  ];
  return (
    <dl className="sb-panel sb-stats" aria-label="Second Brain totals">
      {items.map(([label, value]) => (
        <div key={label} className="sb-stat">
          <dt>{label}</dt>
          <dd>{value.toLocaleString()}</dd>
        </div>
      ))}
      {stats.dirty_documents > 0 && (
        <div className="sb-stats-alert">
          <Badge tone="warning">{stats.dirty_documents} need reindex</Badge>
        </div>
      )}
    </dl>
  );
}
