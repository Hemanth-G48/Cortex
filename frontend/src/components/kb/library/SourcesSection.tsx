import { useState } from 'react';
import { EmptyState } from '../../shared/EmptyState';
import type { KbSource } from '../../../services/api';
import type { KbSyncStatus } from '../../../hooks/kb/useKbSources';
import { formatDateTime, mutedText, smallInput } from './format';
import { Chip, InlineError } from './primitives';

export interface SourceActions {
  scan: (id: number, folder?: string) => void;
  sync: (id: number) => void;
  saveSyncPath: (id: number, path: string) => void;
  reindex: (id: number) => void;
  toggle: (source: KbSource) => void;
  remove: (id: number) => void;
}

interface SourceCardProps {
  source: KbSource;
  busy: string | null;
  syncStatus?: KbSyncStatus;
  actions: SourceActions;
}

const isKnowledgeRoot = (path: string | null | undefined) =>
  path?.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() === 'notes';

function SourceCard({ source: s, busy, syncStatus, actions }: SourceCardProps) {
  // Folder to scan, relative to the source root. Blank scans the whole source.
  const [folder, setFolder] = useState('');
  // External vault mirrored by the "local" adapter (Copy Recent Notes).
  const [syncPath, setSyncPath] = useState<string | null>(null);
  const syncPathValue = syncPath ?? s.sync_source_path ?? '';
  const scanFolder = folder.trim();
  const scanning = busy === `scan-${s.id}`;

  return (
    <div className="card" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>{s.name}</strong>
        <Chip label={s.enabled ? 'enabled' : 'disabled'} color={s.enabled ? '#10b981' : '#9ca3af'} />
      </div>
      <code style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
        {s.root_path}
      </code>
      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
        {s.document_count} docs · {s.files_seen} files · last scan {formatDateTime(s.last_scanned_at)}
        {s.enabled ? (
          <span style={{ marginLeft: '0.5rem', color: '#10b981', fontWeight: 600 }}>● live</span>
        ) : (
          <span style={{ marginLeft: '0.5rem', fontWeight: 600 }}>○ paused</span>
        )}
      </div>
      {isKnowledgeRoot(s.root_path) && (
        <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
          📚 knowledge root — daily-life/ excluded
        </span>
      )}
      {s.sync_type !== 'none' && (
        <div style={{ fontSize: '0.72rem', color: '#7c3aed', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <Chip label={s.sync_type === 'local' ? 'external vault' : s.sync_type} color="#7c3aed" />
          <span>last sync {formatDateTime(syncStatus?.last_scanned_at)}</span>
        </div>
      )}
      {s.sync_type === 'local' && (
        <form
          style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            actions.saveSyncPath(s.id, syncPathValue);
          }}
        >
          <input
            value={syncPathValue}
            onChange={(e) => setSyncPath(e.target.value)}
            placeholder="/path/to/your/Obsidian vault (source of truth)"
            aria-label={`External vault path for ${s.name}`}
            style={{ ...smallInput, flex: 1, minWidth: 200 }}
          />
          <button
            type="submit"
            className="btn btn-sm btn-ghost"
            disabled={busy === `syncpath-${s.id}`}
            title="Save this folder as the external vault that Copy Recent Notes mirrors into notes/"
          >
            {busy === `syncpath-${s.id}` ? 'Saving…' : '💾 Save'}
          </button>
        </form>
      )}
      <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.25rem', flexWrap: 'wrap' }}>
        {s.sync_type !== 'none' && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy === `sync-${s.id}`}
            onClick={() => actions.sync(s.id)}
          >
            {busy === `sync-${s.id}` ? 'Syncing…' : s.sync_type === 'local' ? '📋 Copy Recent Notes' : '🔁 Sync now'}
          </button>
        )}
        {/* One scan control: the whole source, or just the folder typed here. */}
        <form
          style={{ display: 'flex', gap: '0.4rem', flex: 1, minWidth: 240, flexWrap: 'wrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            actions.scan(s.id, scanFolder || undefined);
          }}
        >
          <input
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="folder… (blank = whole source)"
            aria-label={`Folder of ${s.name} to scan (blank scans everything)`}
            style={{ ...smallInput, flex: 1, minWidth: 150 }}
          />
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={scanning}
            title="Ingest new and changed files from the whole source, or only from the folder typed here"
          >
            {scanning ? 'Scanning…' : scanFolder ? '📁 Scan folder' : '▶ Scan now'}
          </button>
        </form>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={busy === `reindex-${s.id}`}
          onClick={() => actions.reindex(s.id)}
        >
          {busy === `reindex-${s.id}` ? 'Reindexing…' : '⟳ Reindex'}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={busy === `toggle-${s.id}`}
          onClick={() => actions.toggle(s)}
        >
          {s.enabled ? 'Pause' : 'Resume'}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          aria-label={`Remove source ${s.name}`}
          title="Remove source"
          disabled={busy === `remove-${s.id}`}
          onClick={() => actions.remove(s.id)}
        >
          🗑
        </button>
      </div>
    </div>
  );
}

interface SourcesSectionProps {
  sources: KbSource[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  busy: string | null;
  syncStatuses: Record<number, KbSyncStatus>;
  actions: SourceActions;
  onAddSource: () => void;
}

export function SourcesSection({
  sources,
  loading,
  error,
  onRetry,
  busy,
  syncStatuses,
  actions,
  onAddSource,
}: SourcesSectionProps) {
  return (
    <section aria-labelledby="kb-sources-heading">
      <h3 id="kb-sources-heading" style={{ margin: '0.75rem 0 0.5rem', fontSize: '0.95rem' }}>
        🗂️ Sources
      </h3>
      {error && <InlineError message={`Could not load sources: ${error}`} onRetry={onRetry} />}
      {loading ? (
        <p role="status" style={mutedText}>
          Loading…
        </p>
      ) : sources.length === 0 ? (
        !error && (
          <EmptyState
            icon="🗂️"
            title="No knowledge sources"
            message="Register your Obsidian vault folder (or any notes directory) to start ingesting."
            action={
              <button type="button" className="btn btn-primary" onClick={onAddSource}>
                Add Source
              </button>
            }
          />
        )
      ) : (
        <div className="card-grid">
          {sources.map((s) => (
            <SourceCard key={s.id} source={s} busy={busy} syncStatus={syncStatuses[s.id]} actions={actions} />
          ))}
        </div>
      )}
    </section>
  );
}
