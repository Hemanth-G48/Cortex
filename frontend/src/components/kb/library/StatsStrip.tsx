import type { KbStats } from '../../../services/api';

/** One-line totals for the vault. */
export function StatsStrip({ stats }: { stats: KbStats }) {
  return (
    <div
      className="card"
      aria-label="Vault totals"
      style={{
        padding: '0.75rem 1rem',
        marginBottom: '1rem',
        display: 'flex',
        gap: '1.25rem',
        flexWrap: 'wrap',
        fontSize: '0.78rem',
      }}
    >
      <span>📄 <strong>{stats.document_count}</strong> docs</span>
      <span>🧩 <strong>{stats.chunk_count}</strong> chunks</span>
      <span>🧠 <strong>{stats.embedding_count}</strong> embedded ({stats.embedded_documents} docs)</span>
      <span>🏷️ <strong>{stats.tag_count}</strong> tags</span>
      <span>💡 <strong>{stats.concept_count}</strong> concepts</span>
      <span>🔗 <strong>{stats.edge_count}</strong> edges · <strong>{stats.duplicate_count}</strong> dup</span>
      {stats.dirty_documents > 0 && (
        <span style={{ color: '#f59e0b', fontWeight: 700 }}>⚠ {stats.dirty_documents} need reindex</span>
      )}
    </div>
  );
}
