import { ExplainPanel } from '../ExplainPanel';
import { MindMapView } from '../MindMapView';
import { NoteActions } from '../NoteActions';
import { QualityPanel } from '../QualityPanel';
import { SummaryPanel } from '../SummaryPanel';
import type { KbChunk, KbDiffResponse, KbDocument, KbVersion } from '../../../services/api';
import { useKbDocumentDetail } from '../../../hooks/kb/useKbDocumentDetail';
import type { Flash } from '../../../hooks/kb/useNotice';
import { DocumentTagsEditor } from './DocumentTagsEditor';
import { CitationsPanel, ConnectSuggestions, LinksPanel } from './DocumentLinksPanel';
import { formatDateTime, mutedText } from './format';
import { Chip, InlineError, Modal } from './primitives';
import { stripFrontMatter } from '../../../utils/frontMatter';

const CHUNKS_SHOWN = 30;
const VERSIONS_SHOWN = 6;

function DocumentHeader({ doc }: { doc: KbDocument }) {
  const tags = doc.metadata?.tags ?? [];
  return (
    <>
      <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.75rem' }}>
        {doc.doc_type.toUpperCase()} · {doc.char_count.toLocaleString()} chars
        {doc.frontmatter?.title ? ` · frontmatter title: ${String(doc.frontmatter.title)}` : ''}
        {doc.content_hash ? ` · hash ${doc.content_hash.slice(0, 10)}…` : ''}
      </p>

      {doc.source_url && (
        <p
          style={{
            fontSize: '0.75rem',
            marginBottom: '0.75rem',
            overflowWrap: 'anywhere',
            color: 'var(--text-secondary)',
          }}
        >
          🔗{' '}
          <a href={doc.source_url} target="_blank" rel="noopener noreferrer">
            {doc.source_url}
          </a>
          {doc.metadata?.retrieved_at ? ` · retrieved ${doc.metadata.retrieved_at}` : ''}
        </p>
      )}

      {tags.length > 0 && (
        <div style={{ marginBottom: '0.75rem' }}>
          {tags.map((t) => (
            <span
              key={t}
              style={{
                marginRight: '0.3rem',
                fontSize: '0.72rem',
                background: 'var(--accent, #2563eb)18',
                color: 'var(--accent, #2563eb)',
                padding: '0.1rem 0.5rem',
                borderRadius: 999,
              }}
            >
              #{t}
            </span>
          ))}
        </div>
      )}

      {doc.metadata?.arxiv_id && (
        <div
          style={{
            marginBottom: '0.75rem',
            padding: '0.6rem 0.75rem',
            borderRadius: 8,
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            fontSize: '0.75rem',
          }}
        >
          <div style={{ fontWeight: 700 }}>📄 arXiv:{doc.metadata.arxiv_id}</div>
          {doc.metadata.authors?.length ? (
            <div style={{ color: 'var(--text-secondary)', marginTop: '0.2rem' }}>{doc.metadata.authors.join(', ')}</div>
          ) : null}
          {doc.metadata.abstract ? (
            <div style={{ marginTop: '0.3rem', opacity: 0.9 }}>
              {doc.metadata.abstract.slice(0, 280)}
              {doc.metadata.abstract.length > 280 ? '…' : ''}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

export function ChunksList({ chunks }: { chunks: KbChunk[] }) {
  // F-04: a chunk that is only front matter has no body to show, so it is left out (count included).
  const bodies = chunks
    .map((c) => ({ c, text: stripFrontMatter(c.content) }))
    .filter((x) => x.text !== '');
  return (
    <>
      <h4 style={{ fontSize: '0.85rem', margin: '0.75rem 0 0.35rem' }}>🧩 Chunks ({bodies.length})</h4>
      <div
        tabIndex={0}
        role="group"
        aria-label="Chunks"
        style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: 220, overflowY: 'auto' }}
      >
        {bodies.slice(0, CHUNKS_SHOWN).map(({ c, text }) => (
          <div key={c.id} style={{ fontSize: '0.75rem', borderLeft: '3px solid var(--accent, #2563eb)', paddingLeft: '0.6rem' }}>
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.65rem' }}>
              #{c.seq} {c.heading_path ?? '—'} · {c.token_estimate} tok · {c.char_start}–{c.char_end}
            </div>
            <div style={{ opacity: 0.85 }}>
              {text.slice(0, 160)}
              {text.length > 160 ? '…' : ''}
            </div>
          </div>
        ))}
        {bodies.length > CHUNKS_SHOWN && (
          <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
            … and {bodies.length - CHUNKS_SHOWN} more
          </span>
        )}
      </div>
    </>
  );
}

interface VersionsListProps {
  versions: KbVersion[];
  diff: KbDiffResponse | null;
  onRestore: (versionId: number) => void;
  onDiff: (from: number, to: number) => void;
}

function VersionsList({ versions, diff, onRestore, onDiff }: VersionsListProps) {
  return (
    <>
      <h4 style={{ fontSize: '0.85rem', margin: '1rem 0 0.35rem' }}>🕘 Versions ({versions.length})</h4>
      {versions.length === 0 ? (
        <p style={{ ...mutedText, fontSize: '0.75rem' }}>No snapshots yet — they appear when a document changes.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {versions.slice(0, VERSIONS_SHOWN).map((v) => (
            <div key={v.id} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.75rem', flexWrap: 'wrap' }}>
              <Chip label={`v${v.version_seq}`} color="#8b5cf6" />
              <span style={{ color: 'var(--text-secondary)' }}>{formatDateTime(v.created_at)}</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Restore version ${v.version_seq}`}
                onClick={() => onRestore(v.id)}
              >
                Restore
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Diff version ${v.version_seq} against the latest`}
                onClick={() => onDiff(v.version_seq, versions[0].version_seq)}
              >
                Diff vs latest
              </button>
            </div>
          ))}
        </div>
      )}

      {diff && (
        <>
          <h4 style={{ fontSize: '0.85rem', margin: '1rem 0 0.35rem' }}>
            Diff v{diff.from_version} → v{diff.to_version} {diff.changed ? '' : '(identical)'}
          </h4>
          <pre
            tabIndex={0}
            style={{
              fontSize: '0.7rem',
              background: '#0f172a',
              color: '#e2e8f0',
              padding: '0.75rem',
              borderRadius: 8,
              maxHeight: 240,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
            }}
          >
            {diff.diff || '(no differences)'}
          </pre>
        </>
      )}
    </>
  );
}

interface DocumentDrawerProps {
  doc: KbDocument;
  flash: Flash;
  onClose: () => void;
  onReindex: (id: number) => void;
  onRemove: (id: number) => void;
  onOpenById: (id: number) => void;
  /** A change in the drawer that the documents list should pick up. */
  onDocumentChanged: () => void;
}

/**
 * Detail view of one document. Mount it with `key={doc.id}` so each document
 * starts from clean state.
 */
export function DocumentDrawer({ doc, flash, onClose, onReindex, onRemove, onOpenById, onDocumentChanged }: DocumentDrawerProps) {
  const detail = useKbDocumentDetail(doc, flash, onDocumentChanged);

  return (
    <Modal
      title={doc.title ?? doc.path_rel ?? `Document #${doc.id}`}
      onClose={onClose}
      large
      style={{ maxWidth: 720, maxHeight: '85vh', overflowY: 'auto' }}
    >
      <DocumentHeader doc={doc} />

      {/* Note intelligence panels load their own data. */}
      <SummaryPanel documentId={doc.id} />
      <NoteActions documentId={doc.id} title={doc.title ?? undefined} onFlash={flash} />
      <ExplainPanel documentId={doc.id} />
      <MindMapView documentId={doc.id} />
      <QualityPanel documentId={doc.id} />

      <DocumentTagsEditor
        applied={detail.appliedTags}
        suggestions={detail.tagSuggestions}
        proposing={detail.proposingTags}
        onCreate={detail.createTag}
        onApply={(id) => void detail.applyTag(id)}
        onReject={(id) => void detail.rejectTag(id)}
        onPropose={() => void detail.proposeTags()}
      />

      <ConnectSuggestions
        items={detail.connectItems}
        busy={detail.connectBusy}
        onConfirm={(id) => void detail.confirmConnect(id)}
      />
      <LinksPanel
        links={detail.links}
        busy={detail.linkBusy}
        onSearch={detail.searchLinkTargets}
        onCreate={detail.createLink}
        onDeleteEdge={(id) => void detail.deleteEdge(id)}
        onOpenDocument={onOpenById}
        linksStatus={detail.linksStatus}
        onRetryLinks={() => void detail.retryLinks()}
        moreBacklinks={detail.moreBacklinks}
        moreBusy={detail.moreBusy}
        onLoadMoreBacklinks={() => void detail.loadMoreBacklinks()}
      />
      <CitationsPanel citations={detail.citations} onExport={() => void detail.exportBibtex()} />

      {detail.error ? (
        <div style={{ marginTop: '0.75rem' }}>
          <InlineError
            message={`Could not load this document’s chunks: ${detail.error}`}
            onRetry={() => void detail.reload()}
          />
        </div>
      ) : detail.loading ? (
        <p role="status" style={{ ...mutedText, marginTop: '0.75rem' }}>
          Loading chunks and versions…
        </p>
      ) : (
        <>
          <ChunksList chunks={detail.chunks} />
          <VersionsList
            versions={detail.versions}
            diff={detail.diff}
            onRestore={(id) => void detail.restoreVersion(id)}
            onDiff={(from, to) => void detail.loadDiff(from, to)}
          />
        </>
      )}

      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={() => onReindex(doc.id)}>
          ⟳ Reindex
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => onRemove(doc.id)}>
          🗑 Delete
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
