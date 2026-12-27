import { useState } from 'react';
import { Badge, Button, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Menu, SectionHeader, Skeleton } from '../../../design/ui';
import { Ellipsis, Plus } from '../../../design/icons';
import type { KbSource } from '../../../services/api';
import type { KbSyncStatus } from '../../../hooks/kb/useKbSources';
import { formatDateTime } from './format';
import '../secondBrain.css';

export interface SourceActions {
  scan: (id: number, folder?: string) => void;
  sync: (id: number) => void;
  saveSyncPath: (id: number, path: string) => void;
  reindex: (id: number) => void;
  toggle: (source: KbSource) => void;
  remove: (source: KbSource) => void;
}

const isKnowledgeRoot = (path: string | null | undefined) =>
  path?.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() === 'notes';

type SourceDialog = 'folder' | 'vault' | null;

interface SourceCardProps {
  source: KbSource;
  busy: string | null;
  syncStatus?: KbSyncStatus;
  actions: SourceActions;
}

function SourceCard({ source: s, busy, syncStatus, actions }: SourceCardProps) {
  const [dialog, setDialog] = useState<SourceDialog>(null);
  // Folder to scan, relative to the source root. Blank scans the whole source.
  const [folder, setFolder] = useState('');
  // External vault mirrored by the "local" adapter (Copy Recent Notes).
  const [syncPath, setSyncPath] = useState<string | null>(null);
  const syncPathValue = syncPath ?? s.sync_source_path ?? '';
  const scanning = busy === `scan-${s.id}`;
  const syncLabel = s.sync_type === 'local' ? 'Copy recent notes' : 'Sync now';

  const menu = [
    { id: 'folder', label: 'Scan a folder…', onSelect: () => setDialog('folder') },
    ...(s.sync_type !== 'none'
      ? [{ id: 'sync', label: busy === `sync-${s.id}` ? 'Syncing…' : syncLabel, disabled: busy === `sync-${s.id}`, onSelect: () => actions.sync(s.id) }]
      : []),
    ...(s.sync_type === 'local' ? [{ id: 'vault', label: 'External vault…', onSelect: () => setDialog('vault') }] : []),
    { id: 'reindex', label: busy === `reindex-${s.id}` ? 'Reindexing…' : 'Reindex source', disabled: busy === `reindex-${s.id}`, onSelect: () => actions.reindex(s.id) },
    { id: 'toggle', label: s.enabled ? 'Pause source' : 'Resume source', disabled: busy === `toggle-${s.id}`, onSelect: () => actions.toggle(s) },
    { id: 'remove', label: 'Remove source…', danger: true, disabled: busy === `remove-${s.id}`, onSelect: () => actions.remove(s) },
  ];

  return (
    <li className="sb-panel sb-source">
      <div className="sb-source-head">
        <span className="sb-source-name">{s.name}</span>
        <Badge tone={s.enabled ? 'success' : 'neutral'} icon={s.enabled}>{s.enabled ? 'Live' : 'Paused'}</Badge>
      </div>
      <code className="sb-mono">{s.root_path}</code>
      <div className="sb-meta">
        {s.document_count} docs · {s.files_seen} files · last scan {formatDateTime(s.last_scanned_at)}
      </div>
      {isKnowledgeRoot(s.root_path) && <div className="sb-meta">Knowledge root: the daily-life folder is excluded.</div>}
      {s.sync_type !== 'none' && (
        <div className="sb-row">
          <Badge tone="info" icon={false}>{s.sync_type === 'local' ? 'External vault' : s.sync_type}</Badge>
          <span className="sb-meta">last sync {formatDateTime(syncStatus?.last_scanned_at)}</span>
        </div>
      )}
      <div className="sb-source-foot">
        <Button
          variant="primary"
          size="sm"
          loading={scanning}
          title="Ingest new and changed files from the whole source"
          onClick={() => actions.scan(s.id)}
        >
          {scanning ? 'Scanning…' : 'Scan now'}
        </Button>
        <Menu
          label={`More actions for ${s.name}`}
          items={menu}
          placement="bottom-end"
          trigger={(p) => (
            <IconButton aria-label={`More actions for ${s.name}`} size="sm" {...p}>
              <Ellipsis size={16} aria-hidden="true" />
            </IconButton>
          )}
        />
      </div>

      <Dialog
        open={dialog === 'folder'}
        title={`Scan a folder of ${s.name}`}
        description="Ingest new and changed files from one folder, relative to the source root."
        onClose={() => setDialog(null)}
        busy={scanning}
        size="sm"
        footer={
          <>
            <Button onClick={() => setDialog(null)} disabled={scanning}>Cancel</Button>
            <Button
              variant="primary"
              loading={scanning}
              onClick={() => { actions.scan(s.id, folder.trim() || undefined); setDialog(null); }}
            >
              {folder.trim() ? 'Scan folder' : 'Scan whole source'}
            </Button>
          </>
        }
      >
        <Field label="Folder" help="Leave blank to scan the whole source.">
          <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="e.g. courses/algorithms" />
        </Field>
      </Dialog>

      <Dialog
        open={dialog === 'vault'}
        title="External vault"
        description="The folder that Copy recent notes mirrors into this source. Your external vault stays the source of truth."
        onClose={() => setDialog(null)}
        busy={busy === `syncpath-${s.id}`}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy === `syncpath-${s.id}`}
              onClick={() => { actions.saveSyncPath(s.id, syncPathValue); setDialog(null); }}
            >
              Save path
            </Button>
          </>
        }
      >
        <Field label={`External vault path for ${s.name}`}>
          <Input value={syncPathValue} onChange={(e) => setSyncPath(e.target.value)} placeholder="/path/to/your/Obsidian vault" />
        </Field>
      </Dialog>
    </li>
  );
}

interface SourcesSectionProps {
  sources: KbSource[] | undefined;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  busy: string | null;
  syncStatuses: Record<number, KbSyncStatus>;
  actions: SourceActions;
  onAddSource: () => void;
}

export function SourcesSection({ sources, loading, error, onRetry, busy, syncStatuses, actions, onAddSource }: SourcesSectionProps) {
  let body;
  if (loading) {
    body = (
      <div className="sb-source-grid" aria-busy="true">
        <Skeleton height="7rem" />
        <Skeleton height="7rem" />
      </div>
    );
  } else if (error && !sources) {
    body = <ErrorState compact title="Couldn’t load sources" message={error} onRetry={onRetry} />;
  } else if (!sources || sources.length === 0) {
    body = (
      <EmptyState
        compact
        title="No knowledge sources yet"
        description="Register your Obsidian vault folder (or any notes directory) to start ingesting."
        action={<Button variant="primary" leadingIcon={<Plus size={14} aria-hidden="true" />} onClick={onAddSource}>Add source</Button>}
      />
    );
  } else {
    body = (
      <ul className="sb-source-grid">
        {sources.map((s) => (
          <SourceCard key={s.id} source={s} busy={busy} syncStatus={syncStatuses[s.id]} actions={actions} />
        ))}
      </ul>
    );
  }
  return (
    <section className="sb-section" aria-label="Sources">
      <SectionHeader level={2} title="Sources" description="Folders and vaults Cortex reads from." />
      {body}
    </section>
  );
}
